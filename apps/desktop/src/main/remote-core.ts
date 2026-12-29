import type { QueryPlan } from '@jellymind/contracts';
import type { Found, Home, IndexStatus, PlanAnswer, Reading } from '@jellymind/core';
import { z } from 'zod';
import type { IndexView } from '../api.ts';
import { viewOf, type Index, type Phase } from './core-host.ts';

const BUSY_MS = 3000;
const IDLE_MS = 60_000;

export type Ask = <T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal, wait?: number) => Promise<T>;
/** Asks a JellyMind server as this viewer. What goes wrong is said in a sentence, or is an error of the network. */
export const askAs = (url: string, who: { token: string; userId: string }, closed?: AbortSignal): Ask => {
  const headers = { Authorization: `Bearer ${who.token}`, 'X-JellyMind-User': who.userId, 'Content-Type': 'application/json' };
  return async <T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal, wait = 15_000): Promise<T> => {
    const response = await fetch(`${url}/v1/${route}`, {
      method, headers, redirect: 'error', ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      signal: AbortSignal.any([AbortSignal.timeout(wait), ...(closed ? [closed] : []), ...(signal ? [signal] : [])]),
    });
    const reply = (await response.json().catch(() => ({}))) as { ok?: T; problem?: string };
    if (!response.ok || !('ok' in reply)) throw new Error(reply.problem ?? 'That is not a JellyMind server');
    // JSON has no undefined, so "nothing" arrives as null.
    return (reply.ok ?? undefined) as T;
  };
};
const KEEP_WAIT_MS = 8000;
const Behind = z.object({ ok: z.object({ address: z.url({ protocol: /^https?$/ }).refine((u) => !new URL(u).username), id: z.string().min(1), name: z.string() }) });
/** Which Jellyfin server a JellyMind server belongs to. It tells anyone, so nothing is sent. */
export async function jellyfinBehind(url: string): Promise<z.output<typeof Behind>['ok']> {
  let response: Response;
  try {
    response = await fetch(`${url}/v1/jellyfin`, { redirect: 'error', signal: AbortSignal.timeout(KEEP_WAIT_MS) });
  } catch (e) {
    throw new Error('The JellyMind server could not be reached', { cause: e });
  }
  const reply: unknown = await response.json().catch(() => undefined);
  const said = Behind.safeParse(reply);
  if (said.success) return said.data.ok;
  // One from before this question asks for a sign-in instead.
  if (response.status === 401 && typeof (reply as { problem?: unknown } | undefined)?.problem === 'string') throw new Error('That JellyMind server is an older version. Update it, or sign in with the address of Jellyfin');
  throw new Error('That is not a JellyMind server');
}
/** The same for what the server keeps for the viewer. */
export const keepAs = (url: string, who: { token: string; userId: string }): Ask => {
  const ask = askAs(url, who);
  return async (method, route, body, signal, wait = KEEP_WAIT_MS) => {
    try {
      return await ask(method, route, body, signal, wait);
    } catch (e) {
      const { name, message } = e as Error;
      // Its own answers are plain errors. Those of the network have names.
      if (name !== 'Error') throw new Error(method === 'GET' ? 'The JellyMind server could not be reached' : 'The JellyMind server could not be reached, so that was not saved', { cause: e });
      if (message === 'No such route') throw new Error('That JellyMind server is an older version. Update it first', { cause: e });
      throw e;
    }
  };
};

/** The index on a JellyMind server. It checks the Jellyfin sign-in sent with every question, and answers only with what that viewer may see. */
export class RemoteCore implements Index {
  readonly #url: string;
  readonly #changed: ((view: IndexView) => void) | undefined;
  readonly #closed = new AbortController();
  readonly #ask: Ask;
  #status: IndexStatus | undefined;
  #phase: Phase = 'starting';
  #problem: string | undefined;
  #timer: NodeJS.Timeout | undefined;
  #thinking = new AbortController();

  /** Without `changed` it only answers `check`, and says nothing by itself. */
  constructor(url: string, who: { token: string; userId: string }, changed?: (view: IndexView) => void) {
    this.#url = url;
    this.#ask = askAs(url, who, this.#closed.signal);
    this.#changed = changed;
    if (changed) void this.#watch();
  }

  /** Tries once. Tells whether the server can be used. */
  async check(): Promise<void> {
    this.#status = await this.#ask<IndexStatus>('GET', 'status');
  }
  async #watch(): Promise<void> {
    try {
      await this.check();
      this.#phase = 'open';
      this.#problem = undefined;
    } catch (e) {
      this.#phase = 'failed';
      this.#problem = (e as Error).name === 'Error' ? (e as Error).message : 'The JellyMind server could not be reached';
    }
    if (this.#closed.signal.aborted) return;
    const view = this.view();
    this.#changed?.(view);
    this.#timer = setTimeout(() => void this.#watch(), view.state === 'ready' ? IDLE_MS : BUSY_MS);
  }

  view(): IndexView {
    return { ...viewOf(this.#phase, this.#status), server: new URL(this.#url).host, ...(this.#problem ? { problem: this.#problem } : {}) };
  }
  get thinks(): boolean {
    return this.#status?.llm ?? false;
  }
  /** The server follows Jellyfin by itself. */
  async sync(): Promise<void> {}
  read = (text: string, lists: string[]): Promise<Reading> => this.#ask('POST', 'read', { text, lists });
  hear = (pcm: Uint8Array): Promise<string> => this.#ask('POST', 'hear', pcm, undefined, 60_000);
  plan = (text: string, lists: string[]): Promise<QueryPlan | undefined> => {
    this.#thinking.abort();
    this.#thinking = new AbortController();
    return this.#ask('POST', 'plan', { text, lists }, this.#thinking.signal, 60_000);
  };
  find = (plan: QueryPlan, options: { only?: string[] | undefined; not?: string[] | undefined }): Promise<PlanAnswer> => this.#ask('POST', 'find', { plan, ...options });
  home: Index['home'] = (taste): Promise<Home | undefined> => this.#ask('POST', 'home', taste);
  similar = (id: string, limit: number): Promise<Found[]> => this.#ask('GET', `similar?${new URLSearchParams({ id, limit: String(limit) })}`);
  standouts: Index['standouts'] = (id, atLeast) => this.#ask('GET', `standouts?${new URLSearchParams({ id, atLeast: String(atLeast) })}`);
  genres = (): Promise<Record<string, string[]>> => this.#ask('GET', 'genres');
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#closed.abort();
  }
}
