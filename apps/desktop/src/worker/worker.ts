/** Holds the search index and the embeddings model, away from the window and the main process. */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BUILT_IN, embeddersFor, OpenAiCompatibleProvider, type Embedder } from '@jellymind/ai';
import { LocalEmbedder } from '@jellymind/ai/local';
import { Core } from '@jellymind/core';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import type { CoreCalls, OpenOptions, Reply, Request } from './protocol.ts';

const port = process.parentPort;
// oxlint-disable-next-line unicorn/require-post-message-target-origin
const send = (reply: Reply) => port.postMessage(reply);

let core: Core | undefined;
const live = (): Core => {
  if (!core) throw new Error('The index is not open');
  return core;
};

async function openStore({ path, vendor }: OpenOptions): Promise<DuckDbStore> {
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
async function builtIn(models: string): Promise<Embedder | undefined> {
  const folder = join(models, BUILT_IN.name);
  if (!existsSync(join(folder, BUILT_IN.file))) return undefined;
  try {
    return await LocalEmbedder.open(folder, BUILT_IN);
  } catch {
    // No runtime for this machine. Full text still works.
    return undefined;
  }
}

const calls: CoreCalls = {
  open: async (o) => {
    const { ai, embeddingsSource } = o;
    const [store, embedders] = await Promise.all([openStore(o), embeddersFor({ ai, embeddingsSource }, () => builtIn(o.models))]);
    core = await Core.open({
      store, embedders, llm: ai?.llm ? new OpenAiCompatibleProvider(ai) : undefined, onStatus: (status) => send({ status }),
    });
    return core.status();
  },
  put: (items) => live().put(items),
  settle: (ids) => live().settle(ids),
  search: (text, options) => live().search(text, options),
  similar: (id, limit) => live().similar(id, limit),
  close: async () => {
    await core?.close();
    core = undefined;
  },
};

port.on('message', ({ data }) => {
  const { id, call, args } = data as Request;
  (calls[call] as (...a: unknown[]) => Promise<unknown>)(...args).then(
    (ok) => send({ id, ok }),
    (e: unknown) => send({ id, problem: (e as Error).message }),
  );
});
