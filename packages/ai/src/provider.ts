import type { z } from 'zod';

export interface ChatJsonRequest<T> {
  /** Stable instructions first, so a server that caches prefixes can reuse them. */
  system: string;
  user: string;
  name: string;
  schema: z.ZodType<T>;
  signal?: AbortSignal;
}

/** What JellyMind needs from an AI server. Only inference and listing models. */
export interface AiProvider {
  listModels(): Promise<string[]>;
  /** One vector per input, in the same order. */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
  /** Throws `AiError` when the reply does not match the schema. The caller decides on retries. */
  chatJson<T>(request: ChatJsonRequest<T>): Promise<T>;
}

export type AiErrorKind = 'not-configured' | 'http' | 'network' | 'bad-reply';

/** Messages never contain a key, a prompt or the server's reply. */
export class AiError extends Error {
  override name = 'AiError';
  readonly kind: AiErrorKind;
  readonly status: number | undefined;
  constructor(kind: AiErrorKind, message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}
