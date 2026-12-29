/** Holds the search index and the embeddings model, away from the window and the main process. */
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { embeddersFor, fromPcm, OpenAiCompatibleProvider, recogniserFor } from '@jellymind/ai';
import { openBuiltIn } from '@jellymind/ai/local';
import { builtInSpeech } from '@jellymind/ai/speech-local';
import { Core } from '@jellymind/core';
import type { SearchStore } from '@jellymind/store';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { connect, PostgresStore } from '@jellymind/store-postgres';
import type { CoreCalls, OpenOptions, Reply, Request } from './protocol.ts';

const port = process.parentPort;
// oxlint-disable-next-line unicorn/require-post-message-target-origin
const send = (reply: Reply) => port.postMessage(reply);

/** Questions that arrive while the index is opening wait for it. */
let opening: Promise<Core> | undefined;
const live = async (): Promise<Core> => {
  if (!opening) throw new Error('The index is not open');
  return opening;
};

let thinking = new AbortController();

async function openStore({ path, vendor, database }: OpenOptions): Promise<SearchStore> {
  if (database) return PostgresStore.open({ db: connect(database.url), schema: database.schema });
  const ftsExtension = ftsExtensionIn(vendor);
  mkdirSync(dirname(path), { recursive: true });
  try {
    return await DuckDbStore.open({ path, ftsExtension });
  } catch (e) {
    // Another process has it, so it is not damaged.
    if (/lock/i.test((e as Error).message)) throw e;
    // Damaged, or from another version. Everything in it can be read from the server again.
    for (const f of [path, `${path}.wal`]) rmSync(f, { force: true });
    return DuckDbStore.open({ path, ftsExtension });
  }
}
const calls: CoreCalls = {
  open: async (o) => {
    const { ai, embeddingsSource } = o;
    opening = (async () => {
      const [store, embedders] = await Promise.all([openStore(o), embeddersFor({ ai, embeddingsSource }, () => openBuiltIn(o.models))]);
      return Core.open({
        store, embedders, llm: ai?.llm ? new OpenAiCompatibleProvider(ai) : undefined, 
        recogniser: recogniserFor(ai && new OpenAiCompatibleProvider(ai).recogniser, builtInSpeech(o.models)), onStatus: (status) => send({ status }),
        onThemes: () => send({ themes: true }),
      });
    })();
    return (await opening).status();
  },
  put: async (items) => (await live()).put(items),
  settle: async (ids) => (await live()).settle(ids),
  read: async (text, lists) => (await live()).read(text, lists),
  hear: async (pcm) => (await live()).hear(fromPcm(pcm)),
  plan: async (text, lists) => {
    thinking.abort();
    thinking = new AbortController();
    return (await live()).plan(text, lists, thinking.signal);
  },
  find: async (plan, options) => (await live()).find(plan, options),
  similar: async (id, limit) => (await live()).similar(id, limit),
  standouts: async (id, atLeast) => (await live()).standouts(id, atLeast),
  home: async (taste) => (await live()).home(taste),
  genres: async () => (await live()).genres(),
  close: async () => {
    const core = await opening?.catch(() => undefined);
    opening = undefined;
    await core?.close();
  },
};

port.on('message', ({ data }) => {
  const { id, call, args } = data as Request;
  (calls[call] as (...a: unknown[]) => Promise<unknown>)(...args).then(
    (ok) => send({ id, ok }),
    (e: unknown) => send({ id, problem: (e as Error).message }),
  );
});
