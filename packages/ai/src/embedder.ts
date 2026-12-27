/** Turns text into vectors, wherever the model runs. */
export interface Embedder {
  /** Changes whenever vectors stop being comparable. Stored with them. */
  readonly fingerprint: string;
  /** One vector of length 1 per text, in the same order. */
  embed(texts: readonly string[], kind: 'query' | 'document', signal?: AbortSignal): Promise<number[][]>;
}

export function normalise(v: ArrayLike<number>): number[] {
  const out = Array.from(v);
  const length = Math.hypot(...out);
  if (!Number.isFinite(length) || length === 0) throw new Error('The model returned an empty vector');
  return out.map((x) => x / length);
}
