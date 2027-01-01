import { createServer, type IncomingMessage, type Server } from 'node:http';
import { fromPcm, isBusy } from '@jellymind/ai';
import { AddMineSchema, PutMineSchema, QueryPlanSchema, RemoveChannelSchema, RemoveMineSchema, SaveChannelSchema } from '@jellymind/contracts';
import type { Core } from '@jellymind/core';
import { z } from 'zod';
import type { JellyfinForApps } from './address.ts';
import type { Keeper } from './keeper.ts';
import { Refused } from './refused.ts';
import type { ShiftStatus } from './shift.ts';
import type { Usage } from './usage.ts';
import type { Viewer, Viewers } from './viewers.ts';

/** Room for the ids of a large library, and no more. */
const MOST_BYTES = 4 * 1024 * 1024;
const Id = z.string().regex(/^[0-9a-f-]{32,36}$/i);
const Ids = z.array(Id).max(100_000);
const Prompt = z.object({ text: z.string().trim().max(500), lists: z.array(z.string().max(300)).max(1000).default([]) });
const Find = z.object({ plan: QueryPlanSchema, only: Ids.optional(), not: Ids.optional(), also: Ids.optional() });
const Weighed = z.object({ id: Id, weight: z.number(), saved: z.boolean().optional() });
const Taste = z.object({ liked: z.array(Weighed).max(10_000), disliked: z.array(Weighed).max(10_000), exclude: Ids, seeds: z.array(Id).max(100) });

async function bytesOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    // Read on without keeping it: a caller cut off while sending never sees the answer. Not for ever, though.
    if (size > 4 * MOST_BYTES) break;
    if (size <= MOST_BYTES) chunks.push(c as Buffer);
  }
  if (size > MOST_BYTES) throw new Refused(413, 'Too large');
  return Buffer.concat(chunks);
}
async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const bytes = await bytesOf(req);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Refused(400, 'Not JSON');
  }
}

/** `Bearer <token>`, or the header Jellyfin's own apps send. */
const tokenOf = (header = ''): string | undefined => /^Bearer (\S+)$/i.exec(header)?.[1] ?? /^MediaBrowser .*\bToken="([^"]+)"/i.exec(header)?.[1];

/** What went past a limit that has a sentence of its own. */
function limitIn(issues: readonly z.core.$ZodIssue[]): string | undefined {
  for (const i of issues) {
    if (i.code === 'too_big' && !i.message.startsWith('Too big')) return i.message;
    const inside = i.code === 'invalid_union' ? limitIn(i.errors.flat()) : undefined;
    if (inside) return inside;
  }
  return undefined;
}

interface Call { core: Core; keeper: Keeper; usage: () => Usage; shift: () => ShiftStatus | undefined; viewer: Viewer; url: URL; body: () => Promise<unknown>; bytes: () => Promise<Buffer>; signal: AbortSignal }
const saveChannel = async ({ keeper, viewer, body }: Call): Promise<unknown> => {
  const { channel, shared } = SaveChannelSchema.parse(await body());
  return keeper.save(viewer, channel, shared);
};
const ROUTES: Record<string, (c: Call) => Promise<unknown>> = {
  'GET /v1/status': async ({ core, usage, shift, viewer }) => {
    const { worker, ...process } = shift() ?? { role: 'both', working: true };
    // What the owner's computers are called is nobody else's business.
    return { ...core.status(), usage: usage(), process: { ...process, ...(worker ? { worker: viewer.administrator ? worker : { since: worker.since } } : {}) } };
  },
  'POST /v1/read': async ({ core, body }) => {
    const { text, lists } = Prompt.parse(await body());
    return core.read(text, lists);
  },
  // The sound itself: 16-bit samples, 16,000 a second.
  'POST /v1/hear': async ({ core, viewer: { visible, userId }, bytes, signal }) => {
    if (!core.status().hears) throw new Refused(501, 'This server has no speech model');
    return core.hear(fromPcm(await bytes()), visible, signal, userId);
  },
  'POST /v1/plan': async ({ core, viewer: { userId }, body, signal }) => {
    const { text, lists } = Prompt.parse(await body());
    return core.plan(text, lists, signal, userId);
  },
  'POST /v1/find': async ({ core, viewer: { visible, userId }, body, signal }) => {
    const { plan, only, not, also } = Find.parse(await body());
    return core.find(plan, { only, not, also, visible, signal, viewer: userId });
  },
  'GET /v1/similar': async ({ core, viewer: { visible }, url }) => {
    const limit = z.coerce.number().int().min(1).max(200).default(14).parse(url.searchParams.get('limit') ?? undefined);
    return core.similar(Id.parse(url.searchParams.get('id')), limit, visible);
  },
  'GET /v1/standouts': async ({ core, viewer: { visible }, url }) =>
    core.standouts(Id.parse(url.searchParams.get('id')), z.coerce.number().min(0).max(10).parse(url.searchParams.get('atLeast') ?? undefined), visible),
  'GET /v1/genres': async ({ core, viewer: { visible } }) => core.genres(visible),
  'POST /v1/home': async ({ core, viewer: { visible }, body }) => core.home(Taste.parse(await body()), visible),

  // What belongs to the viewer. None of these takes a viewer: it is the one the token belongs to.
  'GET /v1/mine': async ({ keeper, viewer, url }) => keeper.all(viewer, z.string().max(100).optional().parse(url.searchParams.get('known') ?? undefined)),
  'POST /v1/mine/put': async ({ keeper, viewer, body }) => keeper.put(viewer, PutMineSchema.parse(await body()).rows),
  'POST /v1/mine/remove': async ({ keeper, viewer, body }) => {
    const what = RemoveMineSchema.parse(await body());
    return keeper.remove(viewer, what.kind, 'ids' in what ? what.ids : undefined);
  },
  'POST /v1/mine/add': async ({ keeper, viewer, body }) => {
    const { rows, channels } = AddMineSchema.parse(await body());
    return keeper.add(viewer, rows, channels);
  },
  'POST /v1/channels/save': saveChannel,
  // The same. A server from before channels could leave genres out has no such route, and so never keeps half a channel.
  'POST /v1/channels/save-leaving-out': saveChannel,
  'POST /v1/channels/remove': async ({ keeper, viewer, body }) => keeper.delete(viewer, RemoveChannelSchema.parse(await body()).id),
};

export interface ApiOptions {
  /** Undefined while the index is opening. */
  ready: () => Core | undefined;
  viewers: Viewers;
  keeper: Keeper;
  /** Told to anyone. `host` is where the caller reached this server. */
  jellyfin: (host: string | undefined) => JellyfinForApps;
  usage: () => Usage;
  /** Who does the background work, where several processes can. */
  shift?: () => ShiftStatus | undefined;
  /** False for a process that only does the background work. It says how it is, and nothing else. */
  answers?: boolean;
}

/**
 * JellyMind's index over HTTP, and what it keeps for each viewer. It answers with ids only, and only ones the caller
 * may see or gave it. The app reads the titles themselves from Jellyfin with its own sign-in.
 */
export function createApi({ ready, viewers, keeper, jellyfin, usage, shift = () => undefined, answers = true }: ApiOptions): Server {
  const answer = async (req: IncomingMessage, signal: AbortSignal): Promise<unknown> => {
    const url = new URL(req.url ?? '/', 'http://here');
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /health') return true;
    if (!answers && route !== 'GET /v1/status') throw new Refused(404, 'This process only does the background work. Ask one that answers requests');
    // For an app that knows only this server's address and has yet to sign in.
    if (route === 'GET /v1/jellyfin') return jellyfin(req.headers.host);
    const handler = Object.hasOwn(ROUTES, route) ? ROUTES[route] : undefined;
    const token = tokenOf(req.headers.authorization);
    if (!token) throw new Refused(401, 'Send your Jellyfin access token');
    const user = z.string().max(100).optional().parse(req.headers['x-jellymind-user']);
    const viewer = await viewers.find(token, user).catch(() => {
      throw new Refused(502, 'Jellyfin did not answer');
    });
    if (!viewer) throw new Refused(401, 'Jellyfin does not accept that access token');
    if (!handler) throw new Refused(404, 'No such route');
    const core = ready();
    if (!core) throw new Refused(503, 'The index is still opening');
    return handler({ core, keeper, usage, shift, viewer, url, body: () => bodyOf(req), bytes: () => bytesOf(req), signal });
  };
  const server = createServer((req, res) => {
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    answer(req, gone.signal).then(
      (ok) => [200, { ok: ok ?? null }] as const,
      (e: unknown) => {
        if (e instanceof Refused) return [e.status, { problem: e.message }] as const;
        if (e instanceof z.ZodError) return [400, { problem: limitIn(e.issues) ?? 'That request is not in the expected form' }] as const;
        if (isBusy(e)) return [503, { problem: (e as Error).message }] as const;
        if (!gone.signal.aborted) console.error('A request failed:', (e as Error).message);
        return [500, { problem: 'Something went wrong' }] as const;
      },
    ).then(([status, body]) => {
      if (res.destroyed) return;
      // Whatever was not read is thrown away with the connection. A server that is stopping takes no more on it.
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(status === 413 || !server.listening ? { Connection: 'close' } : {}) });
      res.end(JSON.stringify(body));
    }).catch(() => res.destroy());
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  return server;
}
