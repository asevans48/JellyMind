import { createHash } from 'node:crypto';
import type { IndexItem, StoredItem } from '@jellymind/store';

/** Raise this when documentText changes, so everything is embedded again. */
const VERSION = 1;

/** What the embeddings model reads about a title. The model was chosen with this wording. */
export function documentText(i: IndexItem): string {
  const people = i.people.slice(0, 6).join(', ');
  // Only the server's own genres, so a match does not make the title be learned again.
  const genres = i.genres.filter((g) => !i.matched?.includes(g));
  const kind = i.type === 'Series' ? 'TV series' : i.type === 'Movie' ? 'Movie' : `Episode of ${i.seriesTitle ?? 'a series'}`;
  return [
    `${i.title}${i.year ? ` (${i.year})` : ''}.`, `${kind}.`, genres.length ? `${genres.join(', ')}.` : '',
    i.overview, people ? `With ${people}.` : '',
  ].filter(Boolean).join(' ');
}

export const toStored = (item: IndexItem): StoredItem => ({
  item, text: documentText(item), hash: createHash('sha256').update(`${VERSION}${JSON.stringify(item)}`).digest('hex').slice(0, 32),
});

/** Lower case, no accents or punctuation, single spaces. */
export const plain = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const key = (s: string) => plain(s).replace(/^(the|a|an) (?=.)/, '');
const trigrams = (s: string): Map<string, number> => {
  const out = new Map<string, number>();
  const padded = `  ${s} `;
  for (let i = 0; i < padded.length - 2; i++) out.set(padded.slice(i, i + 3), (out.get(padded.slice(i, i + 3)) ?? 0) + 1);
  return out;
};

interface Entry { item: IndexItem; keys: { text: string; grams: Map<string, number>; size: number }[] }

/** Finds titles by name, allowing for typing and hearing mistakes. */
export class TitleIndex {
  readonly #entries: Entry[];
  constructor(items: Iterable<IndexItem>) {
    this.#entries = [...items].map((item) => ({
      item,
      keys: [...new Set([item.title, item.originalTitle ?? ''].map(key).filter(Boolean))].map((text) => {
        const grams = trigrams(text);
        return { text, grams, size: [...grams.values()].reduce((a, b) => a + b, 0) };
      }),
    }));
  }

  get names(): string[] {
    return this.#entries.map((e) => e.item.title);
  }

  /** 1 is the exact name, 0.9 and up a clear prefix, 0.5 a plausible slip. */
  find(text: string, options: { limit?: number; atLeast?: number; keep?: (i: IndexItem) => boolean } = {}): { item: IndexItem; score: number }[] {
    const wanted = key(text);
    if (!wanted) return [];
    // "Final Destination" and "The Final Destination" are two films.
    const typed = plain(text);
    const grams = trigrams(wanted);
    const size = [...grams.values()].reduce((a, b) => a + b, 0);
    const score = (k: Entry['keys'][number]) => {
      if (k.text === wanted) return 1;
      let shared = 0;
      for (const [g, n] of grams) shared += Math.min(n, k.grams.get(g) ?? 0);
      const alike = (2 * shared) / (size + k.size);
      if (wanted.length >= 3 && k.text.startsWith(`${wanted} `)) return Math.max(alike, 0.9);
      if (wanted.length >= 3 && k.text.startsWith(wanted)) return Math.max(alike, 0.8);
      if (wanted.length >= 4 && ` ${k.text} `.includes(` ${wanted} `)) return Math.max(alike, 0.7);
      return alike * 0.98;
    };
    return this.#entries
      .filter((e) => options.keep?.(e.item) ?? true)
      .map((e) => ({ item: e.item, score: Math.max(0, ...e.keys.map(score)) }))
      .filter((x) => x.score >= (options.atLeast ?? 0.5))
      .toSorted((a, b) => b.score - a.score || Number(plain(b.item.title) === typed) - Number(plain(a.item.title) === typed) || (b.item.rating ?? 0) - (a.item.rating ?? 0))
      .slice(0, options.limit ?? 10);
  }
}
