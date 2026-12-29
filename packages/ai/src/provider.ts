import type { z } from 'zod';
import type { Resource, Seen } from './resource.ts';

export interface ChatJsonRequest<T> {
  /** Stable instructions first, so a server that caches prefixes can reuse them. */
  system: string;
  user: string;
  name: string;
  schema: z.ZodType<T>;
  signal?: AbortSignal;
  /** Told what the answer said besides the answer. */
  seen?: Seen;
}

/** What JellyMind needs from an AI server. Only inference and listing models. */
export interface AiProvider {
  /** Where its questions are answered, for the queue in front of it. */
  readonly resource?: Resource | undefined;
  listModels(): Promise<string[]>;
  /** One vector per input, in the same order. */
  embed(texts: readonly string[], signal?: AbortSignal, seen?: Seen): Promise<number[][]>;
  /** Throws `AiError` when the reply does not match the schema. The caller decides on retries. */
  chatJson<T>(request: ChatJsonRequest<T>): Promise<T>;
}

/** `busy`: JellyMind did not ask, because it would have taken too long to get a turn. */
export type AiErrorKind = 'not-configured' | 'http' | 'network' | 'bad-reply' | 'busy';

/** Only the part that asks questions. */
export type Asks = Pick<AiProvider, 'chatJson'>;

/** Messages never contain a key, a prompt or the server's reply. */
export class AiError extends Error {
  override name = 'AiError';
  readonly kind: AiErrorKind;
  readonly status: number | undefined;
  /** The server asked not to be asked again for this long. */
  readonly retryMs: number | undefined;
  readonly timedOut: boolean;
  constructor(kind: AiErrorKind, message: string, status?: number, more: { retryMs?: number | undefined; timedOut?: boolean } = {}) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryMs = more.retryMs;
    this.timedOut = more.timedOut ?? false;
  }
}
