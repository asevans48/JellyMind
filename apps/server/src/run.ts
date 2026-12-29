import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { embeddersFor, OpenAiCompatibleProvider, recogniserFor, type Embedder, type Gate, type Recogniser } from '@jellymind/ai';
import type { AppConfig } from '@jellymind/contracts';
import { Core } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import type { SearchStore } from '@jellymind/store';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { connect, PostgresStore } from '@jellymind/store-postgres';
import { indexPages, readCollections, visibleIds } from '@jellymind/sync';
import { createApi } from './api.ts';
import { Keeper } from './keeper.ts';
import { Viewers, type Lookup } from './viewers.ts';

export interface RunOptions {
  config: AppConfig;
  host: string;
  port: number;
  /** Used unless the settings name a database. */
  file: string;
  vendor: string;
  builtIn: () => Promise<Embedder | undefined>;
  speech?: (() => Promise<Recogniser | undefined>) | undefined;
  /** Instead of the store the settings describe. */
  store?: SearchStore;
  /** Instead of the usual queue in front of the models. */
  gate?: Gate;
  log?: (line: string) => void;
}
const EVERY_MS = 15 * 60_000;
const SOON_MS = 5000;

const identity = { deviceId: 'jellymind-server', deviceName: 'JellyMind server', version: '0.1.0' };

function openStore({ config, file, vendor }: RunOptions): Promise<SearchStore> {
  if (config.databaseUrl) return PostgresStore.open({ db: connect(config.databaseUrl) });
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  return DuckDbStore.open({ path: file, ftsExtension: ftsExtensionIn(vendor) });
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
    const status = (e as { response?: { status?: number } }).response?.status;
    if (status === 400 || status === 401 || status === 403 || status === 404) return undefined;
    throw e;
  }
};

export interface Running { url: string; core: Core; synced: Promise<void>; close(): Promise<void> }

export async function run(options: RunOptions): Promise<Running> {
  const { config, log = () => {} } = options;
  // It has no reason to change anything on Jellyfin, so it cannot, whatever the settings say.
  const client = new JellyfinClient({ ...config.jellyfin, readOnly: true, allowTranscode: false, allowSignIn: false }, identity);
  await client.connect();
  const { Id: source } = await client.serverInfo();
  if (!source) throw new Error('The Jellyfin server did not say which one it is');
  const store = options.store ?? (await openStore(options));
  const embedders = await embeddersFor(config, options.builtIn);
  const ai = config.ai && new OpenAiCompatibleProvider(config.ai);
  const core = await Core.open({ store, embedders, llm: config.ai?.llm ? ai : undefined, recogniser: recogniserFor(ai?.recogniser, options.speech), gate: options.gate });
  const viewers = new Viewers(lookupIn(config));

  const closed = new AbortController();
  let syncing: Promise<void> | undefined;
  let again = false;
  const read = async () => {
    do {
      again = false;
      const libraries = await client.libraries();
      const ids: string[] = [];
      let changed = 0;
      for await (const items of indexPages(client, libraries, await readCollections(client, libraries))) {
        if (closed.signal.aborted) return;
        changed += await core.put(items);
        ids.push(...items.map((i) => i.id));
      }
      await core.settle(ids);
      viewers.forget();
      log(`Read ${ids.length} titles, ${changed} new or different`);
    } while (again && !closed.signal.aborted);
  };
  const sync = () => {
    if (syncing) again = true;
    return (syncing ??= read().finally(() => (syncing = undefined)));
  };
  const quietly = () => void sync().catch((e: unknown) => log(`Reading the library failed: ${(e as Error).message}`));
  const synced = sync();
  synced.catch((e: unknown) => log(`Reading the library failed: ${(e as Error).message}`));
  const timer = setInterval(quietly, EVERY_MS);
  let soon: NodeJS.Timeout | undefined;
  const unwatch = client.watch({
    onLibraryChanged: () => {
      clearTimeout(soon);
      soon = setTimeout(quietly, SOON_MS);
    },
  });

  const server = createApi(() => core, viewers, new Keeper(store.viewers, source));
  await new Promise<void>((ok, no) => server.once('error', no).listen(options.port, options.host, ok));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${options.host.includes(':') ? `[${options.host}]` : options.host}:${port}`, core, synced,
    close: async () => {
      closed.abort();
      clearInterval(timer);
      clearTimeout(soon);
      unwatch();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await syncing?.catch(() => {});
      await core.close();
    },
  };
}
