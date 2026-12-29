import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-node';
import { normalise, type Embedder } from './embedder.ts';
import { BUILT_IN, type LocalModel } from './models.ts';
import { BUILT_IN_MODELS, threadsFor } from './resource.ts';

/** Runs an embeddings model on this machine's CPU. Nothing leaves the machine, and nothing is downloaded. */
export class LocalEmbedder implements Embedder {
  readonly fingerprint: string;
  readonly resource = BUILT_IN_MODELS;
  readonly #model: LocalModel;
  readonly #tokenizer: Tokenizer;
  readonly #session: ort.InferenceSession;

  private constructor(model: LocalModel, tokenizer: Tokenizer, session: ort.InferenceSession) {
    this.#model = model;
    this.#tokenizer = tokenizer;
    this.#session = session;
    this.fingerprint = `local:${model.name}@${model.revision}`;
  }

  static async open(folder: string, model: LocalModel, options: { threads?: number } = {}): Promise<LocalEmbedder> {
    const json = async (name: string) => JSON.parse(await readFile(join(folder, name), 'utf8')) as object;
    const tokenizer = new Tokenizer(await json('tokenizer.json'), await json('tokenizer_config.json'));
    const session = await ort.InferenceSession.create(join(folder, model.file), {
      // Leaves room for the window and for video conversion.
      intraOpNumThreads: options.threads ?? threadsFor(availableParallelism()), interOpNumThreads: 1, logSeverityLevel: 3,
    });
    return new LocalEmbedder(model, tokenizer, session);
  }

  async close(): Promise<void> {
    await this.#session.release();
  }

  async embed(texts: readonly string[], kind: 'query' | 'document', signal?: AbortSignal): Promise<number[][]> {
    const prefix = kind === 'query' ? this.#model.queryPrefix : this.#model.documentPrefix;
    const out: number[][] = [];
    // One at a time: a compressed model's result depends slightly on what shares its batch.
    for (const text of texts) {
      signal?.throwIfAborted();
      out.push(await this.#one(prefix + text));
    }
    return out;
  }

  async #one(text: string): Promise<number[]> {
    let { ids } = this.#tokenizer.encode(text);
    const { maxTokens, pooling } = this.#model;
    // The closing marker is kept when the text is cut.
    if (ids.length > maxTokens) ids = [...ids.slice(0, maxTokens - 1), ids.at(-1) as number];
    const tensor = (fill: (i: number) => number) =>
      new ort.Tensor('int64', BigInt64Array.from(ids, (_, i) => BigInt(fill(i))), [1, ids.length]);
    const inputs: Record<string, ort.Tensor> = { input_ids: tensor((i) => ids[i] ?? 0), attention_mask: tensor(() => 1) };
    if (this.#session.inputNames.includes('token_type_ids')) inputs['token_type_ids'] = tensor(() => 0);
    const result = await this.#session.run(inputs);
    const output = result[pooling === 'sentence' ? 'sentence_embedding' : 'last_hidden_state'];
    if (!output) throw new Error(`${this.#model.name} has no such output`);
    const data = output.data as Float32Array;
    const size = output.dims.at(-1) as number;
    if (pooling !== 'mean') return normalise(data.subarray(0, size));
    const sum = new Float64Array(size);
    for (let i = 0; i < data.length; i++) sum[i % size] = (sum[i % size] ?? 0) + (data[i] ?? 0);
    return normalise(sum);
  }
}

/** The model that ships with JellyMind. Undefined when it is not there or this machine cannot run it; full text still works. */
export async function openBuiltIn(models: string): Promise<Embedder | undefined> {
  const folder = join(models, BUILT_IN.name);
  if (!existsSync(join(folder, BUILT_IN.file))) return undefined;
  return LocalEmbedder.open(folder, BUILT_IN).catch(() => undefined);
}
