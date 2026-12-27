import { createHash } from 'node:crypto';
import type { Embedder } from './embedder.ts';
import { AiError, type AiProvider, type ChatJsonRequest } from './provider.ts';

/**
 * For tests and CI. The same text always gets the same vector, and texts that share words get
 * similar vectors, so ranking tests mean something.
 */
export class FakeAiProvider implements AiProvider {
  readonly #dimensions: number;
  readonly #replies: Map<string, unknown>;

  constructor(options: { dimensions?: number; replies?: Record<string, unknown> } = {}) {
    this.#dimensions = options.dimensions ?? 64;
    this.#replies = new Map(Object.entries(options.replies ?? {}));
  }

  async listModels(): Promise<string[]> {
    return ['fake'];
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    return texts.map((text) => {
      const v = Array.from({ length: this.#dimensions }, () => 0);
      for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? ['']) {
        const h = createHash('sha256').update(word).digest();
        const slot = h.readUInt32BE(0) % this.#dimensions;
        v[slot] = (v[slot] ?? 0) + 1;
      }
      const length = Math.hypot(...v);
      return v.map((x) => x / length);
    });
  }

  /** Returns the canned reply registered for this exact user message. */
  async chatJson<T>({ user, schema }: ChatJsonRequest<T>): Promise<T> {
    if (!this.#replies.has(user)) throw new AiError('bad-reply', 'The fake has no reply for this prompt');
    const parsed = schema.safeParse(this.#replies.get(user));
    if (!parsed.success) throw new AiError('bad-reply', 'The canned reply does not match the schema');
    return parsed.data;
  }
}

/** The fake provider's vectors behind the embedder interface. */
export class FakeEmbedder implements Embedder {
  readonly fingerprint: string;
  readonly #provider: FakeAiProvider;
  /** Set to make every call fail, as when a server is off. */
  broken = false;
  calls = 0;

  constructor(name = 'fake', dimensions = 256) {
    this.fingerprint = name;
    this.#provider = new FakeAiProvider({ dimensions });
  }
  async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls++;
    if (this.broken) throw new AiError('network', 'The fake is switched off');
    return this.#provider.embed(texts);
  }
}
