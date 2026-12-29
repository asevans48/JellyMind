import type { AiConfig } from '@jellymind/contracts';
import { normalise, type Embedder } from './embedder.ts';
import { OpenAiCompatibleProvider } from './openai-compatible.ts';
import { AiError } from './provider.ts';
import type { Resource, Seen } from './resource.ts';

const BATCH = 32;
/** Someone is waiting for a search, and the built-in model can answer it instead. */
const QUERY_MS = 3000;
const REST_MS = 60_000;

/** Offloads the work to the AI server. */
export class ServerEmbedder implements Embedder {
  readonly fingerprint: string;
  readonly resource: Resource;
  readonly #provider: OpenAiCompatibleProvider;
  #restUntil = 0;

  constructor(config: AiConfig) {
    if (!config.embeddings) throw new AiError('not-configured', 'No embeddings model is configured');
    this.fingerprint = `server:${config.embeddings.model}:${config.embeddings.dimensions ?? 'default'}`;
    this.#provider = new OpenAiCompatibleProvider(config);
    this.resource = this.#provider.resourceFor('embeddings', config.embeddings.model);
  }

  async embed(texts: readonly string[], kind: 'query' | 'document', signal?: AbortSignal, seen?: Seen): Promise<number[][]> {
    if (kind === 'document') return this.#send(texts, signal, seen);
    // After a failure searches skip the server for a minute, so each one does not wait in turn.
    if (Date.now() < this.#restUntil) throw new AiError('network', 'The AI server did not answer a moment ago');
    const limit = AbortSignal.timeout(QUERY_MS);
    try {
      return await this.#send(texts, signal ? AbortSignal.any([signal, limit]) : limit, seen);
    } catch (e) {
      if (!signal?.aborted) this.#restUntil = Date.now() + REST_MS;
      throw e;
    }
  }

  async #send(texts: readonly string[], signal?: AbortSignal, seen?: Seen): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      out.push(...(await this.#provider.embed(texts.slice(i, i + BATCH), signal, seen)).map(normalise));
    }
    return out;
  }
}
