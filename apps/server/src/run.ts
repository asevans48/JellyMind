import { existsSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { embeddersFor, OpenAiCompatibleProvider, recogniserFor, type Embedder, type Gate, type Recogniser } from '@jellymind/ai';
import type { AppConfig } from '@jellymind/contracts';
import { Core } from '@jellymind/core';
import { JellyfinClient, JellyfinError } from '@jellymind/jellyfin';
import type { SearchStore } from '@jellymind/store';
import { DuckDbStore, ftsExtensionIn, isInUse } from '@jellymind/store-duckdb';
import { connect, PostgresStore } from '@jellymind/store-postgres';
import { visibleIds } from '@jellymind/sync';
import { addressFor, isLoopback } from './address.ts';
import { createApi } from './api.ts';
import { Copies, copiesIn } from './copies.ts';
import { Keeper } from './keeper.ts';
import { Reading } from './reading.ts';
import { Shift, type Role } from './shift.ts';
import { Meter } from './usage.ts';
import { Viewers, type Lookup } from './viewers.ts';

export interface RunOptions {
  config: AppConfig;
  host: string;
  port: number;
  /** `api` answers, `worker` fills the index, and `both` answers and fills the index when no other process does. */
  role?: Role | undefined;
  /** Used unless the settings name a database. */
  file: string;
  vendor: string;
  /** Copies of the file. */
  copies?: { folder: string; everyHours: number; keep: number } | undefined;
  /** Jellyfin's address as apps reach it. Worked out from the one in `config` without it. */
  jellyfinForApps?: string | undefined;
  builtIn: () => Promise<Embedder | undefined>;
  speech?: (() => Promise<Recogniser | undefined>) | undefined;
  /** Instead of the store the settings describe. */
  store?: SearchStore;
  /** Instead of the usual queue in front of the models. */
  gate?: Gate;
  log?: (line: string) => void;
}
/** Questions about who works and what changed have a right to a quick answer. Without one, a process that works must stop in time. */
const QUICK_MS = 4000;
/** Docker ends a container 10 seconds after asking it to stop. */
const FINISH_MS = 8000;
/** How long a request that has just arrived gets to be read, once the server is told to stop. */
const UNREAD_MS = 100;

const identity = { deviceId: 'jellymind-server', deviceName: 'JellyMind server', version: '0.1.0' };

/**
 * The database holds what viewers own, which cannot be made again. So it is never deleted or replaced here: a file that
 * does not open, or that is gone while there are copies of it, stops the start instead.
 */
async function openStore({ config, file, vendor, copies, log }: RunOptions): Promise<SearchStore> {
  if (config.databaseUrl) return PostgresStore.open({ db: connect(config.databaseUrl), quick: connect(config.databaseUrl, { most: 2, answerMs: QUICK_MS }) });
  const ftsExtension = ftsExtensionIn(vendor);
  if (!existsSync(ftsExtension)) throw new Error(`${ftsExtension} is missing. "node packages/store-duckdb/scripts/fetch-fts.ts" fetches it`);
  if (file !== ':memory:') {
    if (copies && !existsSync(file) && copiesIn(copies.folder).length) {
      throw new Error(`The database ${file} is gone, but there are copies of it in ${copies.folder}. Restore one with "manage.ts restore", or move that folder away to start with nothing`);
    }
    mkdirSync(dirname(file), { recursive: true });
  }
  return DuckDbStore.open({ path: file, ftsExtension, log }).catch((e: unknown) => {
    if (isInUse(e)) throw new Error(`The database ${file} is in use. Is JellyMind running already?`, { cause: e });
    throw new Error(`The database ${file} could not be opened, and was left as it is. "manage.ts restore" goes back to a copy. DuckDB says: ${(e as Error).message}`, { cause: e });
  });
}

/** Reads with the caller's own token, and never writes. */
const lookupIn = (config: AppConfig): Lookup => async (token, user) => {
  const as = (userId?: string) =>
    new JellyfinClient({ url: config.jellyfin.url, apiKey: token, ...(userId ? { userId } : {}), readOnly: true, allowTranscode: false, allowSignIn: false }, identity);
  try {
    // A user's token speaks for that user alone, whatever they ask. An API key has no user, so it has to say.
    const who = await as().tokenUser(user);
    if (!who) return undefined;
    const client = as(who.id);
    await client.connect();
    return { userId: who.id, administrator: who.administrator, visible: await visibleIds(client) };
  } catch (e) {
    const status = e instanceof JellyfinError ? e.status : undefined;
    if (status === 400 || status === 401 || status === 403 || status === 404) return undefined;
    throw e;
  }
};

export interface Running {
  url: string;
  core: Core;
  /** The library was read once, or another process does that. */
  synced: Promise<void>;
  /** Lets requests finish for this long. */
  close(waitMs?: number): Promise<void>;
}

export async function run(options: RunOptions): Promise<Running> {
  const { config, role = 'both', log = () => {} } = options;
  // It has no reason to change anything on Jellyfin, so it cannot, whatever the settings say.
  const client = new JellyfinClient({ ...config.jellyfin, readOnly: true, allowTranscode: false, allowSignIn: false }, identity);
  await client.connect();
  const { Id: source, ServerName: name = 'Jellyfin' } = await client.serverInfo();
  if (!source) throw new Error('The Jellyfin server did not say which one it is');
  const store = options.store ?? (await openStore(options));
  const { shared } = store;
  if (role !== 'both' && !shared) throw new Error(`A process that is only ${role} needs a Postgres database`);
  const embedders = await embeddersFor(config, options.builtIn);
  const ai = config.ai && new OpenAiCompatibleProvider(config.ai);
  const core = await Core.open({ store, embedders, llm: config.ai?.llm ? ai : undefined, recogniser: recogniserFor(ai?.recogniser, options.speech), gate: options.gate, follows: shared !== undefined });
  const viewers = new Viewers(lookupIn(config));

  const read = () => new Reading({ client, core, changed: () => viewers.forget(), log });
  let reading: Reading | undefined;
  let shift: Shift | undefined;
  let synced: Promise<void>;
  if (shared) {
    let ready!: () => void;
    synced = new Promise((r) => (ready = r));
    let titles = false;
    shift = new Shift({
      shared, role, name: `${hostname()} (process ${process.pid})`, log,
      work: async (signal) => {
        const over = new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })));
        await core.lead();
        const mine = signal.aborted ? undefined : read();
        mine?.first.then(ready, ready);
        await over;
        mine?.stop();
        await Promise.all([mine?.ended(), core.follow()]);
      },
      catchUp: async (look) => {
        const changed = await core.catchUp(look);
        // While the library is being read there is something new at each look. What viewers may see is asked again after the last of it.
        if (titles && !changed) viewers.forget();
        titles = changed;
        if (look.worker?.holds) ready();
      },
    });
    if (role === 'api') ready();
    await shift.start().catch(async (e: unknown) => {
      await core.close();
      throw e;
    });
  } else {
    reading = read();
    synced = reading.first;
    synced.catch(() => {});
  }

  const jellyfin = options.jellyfinForApps ?? config.jellyfin.url;
  if (isLoopback(jellyfin)) {
    log(options.jellyfinForApps
      ? 'JELLYMIND_JELLYFIN_PUBLIC_URL is an address that works on this computer only, so apps on other devices are given the one they reached JellyMind at, with that port'
      : "Jellyfin's address in the settings works on this computer only, so apps on other devices are given the one they reached JellyMind at, with Jellyfin's port. If that is not right, set JELLYMIND_JELLYFIN_PUBLIC_URL");
  }
  const meter = new Meter();
  const copies = options.copies && options.file !== ':memory:' ? new Copies({ store, ...options.copies, log }) : undefined;
  const server = createApi({
    ready: () => core, viewers, answers: role !== 'worker', shift: () => shift?.status(), keeper: new Keeper(store.viewers, source, shift?.now), usage: () => meter.usage(store.size?.()),
    jellyfin: (host) => ({ address: addressFor(jellyfin, host), id: source, name }),
  });
  await new Promise<void>((ok, no) => server.once('error', no).listen(options.port, options.host, ok)).catch(async (e: unknown) => {
    // Or nobody could do the background work until the lock runs out.
    await shift?.close();
    throw e;
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${options.host.includes(':') ? `[${options.host}]` : options.host}:${port}`, core, synced,
    close: async (waitMs = FINISH_MS) => {
      copies?.stop();
      meter.close();
      reading?.stop();
      // First of all, so that another process can go on with the work while this one still answers.
      const left = shift?.close();
      core.hurry();
      // Closing drops every connection that looks idle, also one whose request has arrived and is not read yet.
      await new Promise((r) => setTimeout(r, UNREAD_MS));
      const cut = setTimeout(() => server.closeAllConnections(), waitMs);
      await new Promise<void>((done) => server.close(() => done()));
      clearTimeout(cut);
      await Promise.all([left, reading?.ended()]);
      await core.close();
    },
  };
}
