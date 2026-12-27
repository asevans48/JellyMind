import type { AppConfig } from '@jellymind/contracts';
import type { Embedder } from './embedder.ts';
import { ServerEmbedder } from './server-embedder.ts';

/**
 * The embedders to keep an index for, best first. Vectors from different models cannot be compared,
 * so each has its own index, and a search uses the first one that is complete and answering.
 * An empty list means full-text search only.
 */
export async function embeddersFor(
  config: Pick<AppConfig, 'ai' | 'embeddingsSource'>, builtIn: () => Promise<Embedder | undefined>,
): Promise<Embedder[]> {
  const { ai, embeddingsSource: source } = config;
  const server = source !== 'built-in' && ai?.embeddings ? new ServerEmbedder(ai) : undefined;
  const local = source === 'server' ? undefined : await builtIn();
  return [server, local].filter((e) => e !== undefined);
}

/** Asks each in turn, and says which one answered so the matching index is searched. */
export async function embedQuery(
  text: string, embedders: readonly Embedder[], signal?: AbortSignal,
): Promise<{ fingerprint: string; vector: number[] } | undefined> {
  for (const e of embedders) {
    try {
      const [vector] = await e.embed([text], 'query', signal);
      if (vector) return { fingerprint: e.fingerprint, vector };
    } catch {
      signal?.throwIfAborted();
    }
  }
  return undefined;
}
