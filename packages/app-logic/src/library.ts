import { facts } from './format.ts';
import type { Card, Library, Row } from './types.ts';

const GENRE_NAMES: Record<string, string> = {
  'science fiction': 'Sci-fi', 'sci-fi': 'Sci-fi', scifi: 'Sci-fi', 'sci fi': 'Sci-fi', 'sf': 'Sci-fi',
  musical: 'Music', documentaries: 'Documentary', romantic: 'Romance',
};

/** One spelling per genre, and "Sci-Fi & Fantasy" counted as both. */
export function cleanGenres(raw: readonly string[]): string[] {
  const names = raw
    .flatMap((g) => g.split(/\s*[&/|]\s*/))
    .map((g) => g.trim())
    .filter(Boolean)
    .map((g) => GENRE_NAMES[g.toLowerCase()] ?? g);
  return [...new Set(names)];
}

export interface Filters {
  type?: 'Movie' | 'Series' | undefined;
  genres?: string[];
  unwatched?: boolean;
  decade?: number | undefined;
  maxMinutes?: number | undefined;
  minRating?: number | undefined;
  sort?: Sort;
}
export type Sort = 'title' | 'newest' | 'rating' | 'year' | 'shortest';

const name = (c: Card) => c.title.replace(/^(the|a|an)\s+/i, '').toLowerCase();
const ORDER: Record<Sort, (a: Card, b: Card) => number> = {
  title: (a, b) => name(a).localeCompare(name(b), undefined, { numeric: true }),
  newest: (a, b) => (b.added ?? '').localeCompare(a.added ?? ''),
  rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
  year: (a, b) => (b.year ?? 0) - (a.year ?? 0),
  shortest: (a, b) => (a.duration ?? Infinity) - (b.duration ?? Infinity),
};
export const sortCards = (cards: readonly Card[], by: Sort): Card[] => cards.toSorted(ORDER[by]);

/** Several genres mean titles that have all of them. */
export function filterCards(cards: readonly Card[], f: Filters): Card[] {
  const kept = cards.filter(
    (c) =>
      (!f.type || c.type === f.type) &&
      (f.genres ?? []).every((g) => c.genres.includes(g)) &&
      (!f.unwatched || !c.played) &&
      (f.decade === undefined || (c.year !== undefined && Math.floor(c.year / 10) * 10 === f.decade)) &&
      (f.maxMinutes === undefined || (c.duration !== undefined && c.duration <= f.maxMinutes * 60)) &&
      (f.minRating === undefined || (c.rating ?? 0) >= f.minRating),
  );
  return f.sort ? sortCards(kept, f.sort) : kept;
}

export function genreList(cards: readonly Card[]): { name: string; count: number; art: string[] }[] {
  const by = new Map<string, Card[]>();
  for (const c of cards) for (const g of c.genres) by.set(g, [...(by.get(g) ?? []), c]);
  return [...by]
    .map(([genre, list]) => ({
      name: genre,
      count: list.length,
      art: sortCards(list, 'rating').flatMap((c) => c.poster ?? []).slice(0, 4),
    }))
    .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '');

/** Every word must appear somewhere. Titles outrank genres, which outrank plots. */
export function search(cards: readonly Card[], text: string, limit = 60): Card[] {
  const phrase = plain(text).trim();
  const words = phrase.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  if (!words.length) return [];
  const scored = cards.flatMap((card) => {
    const title = plain(card.title);
    const genres = plain(card.genres.join(' '));
    const rest = plain(`${card.overview} ${card.year ?? ''}`);
    let score = title === phrase ? 100 : title.startsWith(phrase) ? 60 : title.includes(phrase) ? 40 : 0;
    for (const w of words) {
      if (title.split(/[^\p{L}\p{N}]+/u).some((t) => t.startsWith(w))) score += 10;
      else if (title.includes(w)) score += 6;
      else if (genres.includes(w)) score += 4;
      else if (rest.includes(w)) score += 1;
      else return [];
    }
    return [{ card, score }];
  });
  return scored
    .toSorted((a, b) => b.score - a.score || (b.card.rating ?? 0) - (a.card.rating ?? 0))
    .slice(0, limit)
    .map((s) => s.card);
}

/** Until embeddings arrive (Phase 2): shared genres, then rating. */
export function related(cards: readonly Card[], to: Card, limit = 14): Card[] {
  return cards
    .filter((c) => c.id !== to.id && c.type === to.type)
    .map((c) => ({ c, shared: c.genres.filter((g) => to.genres.includes(g)).length }))
    .filter((x) => x.shared > 0)
    .toSorted((a, b) => b.shared - a.shared || (b.c.rating ?? 0) - (a.c.rating ?? 0))
    .slice(0, limit)
    .map((x) => x.c);
}

const DAY = 86_400_000;
/** Newest first; untouched for 30 days goes to the end, for 90 days off the home page. */
export function finishRow(cards: readonly Card[], now: number): Card[] {
  const age = (c: Card) => (now - Date.parse(c.lastPlayed ?? '1970-01-01')) / DAY;
  const recent = cards.filter((c) => age(c) < 90).toSorted((a, b) => age(a) - age(b));
  return [...recent.filter((c) => age(c) < 30), ...recent.filter((c) => age(c) >= 30)].slice(0, 12);
}

/** Genres of what the viewer finished, started or saved, most common first. */
export function topGenres(titles: readonly Card[]): string[] {
  const weight = new Map<string, number>();
  for (const c of titles) {
    const w = (c.favourite ? 3 : 0) + (c.played ? 2 : 0) + (c.position ? 1 : 0);
    if (w) for (const g of c.genres) weight.set(g, (weight.get(g) ?? 0) + w);
  }
  return [...weight].toSorted((a, b) => b[1] - a[1]).map(([g]) => g);
}

/** The home page from Jellyfin data alone. Each title appears at most twice. */
export function homeRows(library: Library, now: number): { hero: Card | undefined; rows: Row[] } {
  const { titles } = library;
  const unwatched = titles.filter((c) => !c.played && !c.position);
  const favourites = topGenres(titles);
  const taste = (c: Card) =>
    (c.rating ?? 5) + favourites.slice(0, 3).filter((g) => c.genres.includes(g)).length * 0.7 + (c.favourite ? 2 : 0);
  const best = unwatched.toSorted((a, b) => taste(b) - taste(a));
  // Changes daily, not on every visit.
  const day = Math.floor(now / DAY);
  const pool = best.filter((c) => c.wide && c.overview).slice(0, 10);
  const hero = pool[day % (pool.length || 1)];

  const genreRows = (favourites.length ? favourites : genreList(titles).map((g) => g.name)).slice(0, 4);
  const plan: Row[] = [
    { id: 'finish', title: 'Finish watching', reason: 'Movies you started', shape: 'wide', cards: finishRow(library.finish, now) },
    { id: 'next', title: 'Continue watching', reason: 'Next episodes in series you follow', shape: 'wide', cards: library.next.slice(0, 20) },
    { id: 'saved', title: 'From your list', reason: 'Saved, not watched yet', shape: 'poster', cards: titles.filter((c) => c.favourite && !c.played) },
    { id: 'new-movies', title: 'Recently added movies', shape: 'poster', cards: sortCards(titles.filter((c) => c.type === 'Movie'), 'newest') },
    { id: 'new-shows', title: 'Recently added shows', shape: 'poster', cards: sortCards(titles.filter((c) => c.type === 'Series'), 'newest') },
    ...genreRows.map((g, i): Row => ({
      id: `genre:${g}`, title: g, shape: 'poster', cards: best.filter((c) => c.genres.includes(g)),
      ...(i === 0 && favourites.length ? { reason: 'Your most-watched genre' } : {}),
    })),
    { id: 'rated', title: 'Well rated, not watched', shape: 'poster', cards: sortCards(unwatched.filter((c) => (c.rating ?? 0) >= 7), 'rating') },
    { id: 'short', title: 'Short on time', reason: 'Under 95 minutes', shape: 'poster', cards: best.filter((c) => c.type === 'Movie' && c.duration && c.duration < 95 * 60) },
  ];
  const seen = new Map<string, number>();
  const rows = plan.flatMap((row) => {
    const personal = row.shape === 'wide' || row.id === 'saved';
    const cards = row.cards.filter((c) => personal || (seen.get(c.id) ?? 0) < 2).slice(0, 24);
    if (cards.length < (personal ? 1 : 4)) return [];
    for (const c of cards) seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    return [{ ...row, cards }];
  });
  return { hero, rows };
}

export const line = (c: Card, ...more: string[]): string => facts(c.year, ...more);
