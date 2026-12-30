import { facts } from './format.ts';
import type { Card, HomeParts, Library, Row, LaterItem } from './types.ts';

/** `null` stands for titles where it is not known. Several values of one kind mean any of them. */
export interface Filters {
  type?: 'Movie' | 'Series' | undefined;
  /** Titles that have all of them, or with `anyGenre` at least one. */
  genres?: string[];
  anyGenre?: boolean | undefined;
  watched?: boolean | undefined;
  /** "A" to "Z", and "#" for everything else. */
  letters?: string[];
  decades?: (number | null)[];
  /** 1 is a rating from 0 to 1, 2 is above 1 and up to 2, and so on to 10. */
  ratings?: (number | null)[];
  /** The upper end of each range in RUNTIMES. */
  runtimes?: (number | null)[];
  sort?: Sort;
  /** Without it, the direction that suits the sort. */
  descending?: boolean | undefined;
}
export type Sort = 'title' | 'added' | 'rating' | 'year' | 'runtime';
/** Best and newest come first; names and lengths go up. */
export const DESCENDS: Record<Sort, boolean> = { title: false, added: true, rating: true, year: true, runtime: false };

const name = (c: Card) => c.title.replace(/^(the|a|an)\s+/i, '').toLowerCase();
const byName = (a: Card, b: Card) => name(a).localeCompare(name(b), undefined, { numeric: true });
const VALUE: Record<Exclude<Sort, 'title'>, (c: Card) => number | undefined> = {
  added: (c) => (c.added ? Date.parse(c.added) : undefined), rating: (c) => c.rating, year: (c) => c.year, runtime: (c) => c.duration,
};
/** Titles with nothing to sort by come last either way, and equal ones go by name. */
export function sortCards(cards: readonly Card[], by: Sort, descending = DESCENDS[by]): Card[] {
  const way = descending ? -1 : 1;
  if (by === 'title') return cards.toSorted((a, b) => way * byName(a, b));
  const value = VALUE[by];
  return cards.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined) || byName(a, b);
    return way * (x - y) || byName(a, b);
  });
}

/** Minutes. Each range is above the one before it and up to this. */
export const RUNTIMES = [60, 90, 120, 150, Infinity];
/** Where a title is filed. By the name it is sorted under, so "The Matrix" is at M. */
export const letterOf = (c: Card): string => /^[a-z]/.exec(plain(name(c)))?.[0].toUpperCase() ?? '#';
const decadeOf = (c: Card) => (c.year ? Math.floor(c.year / 10) * 10 : null);
const ratingOf = (c: Card) => (c.rating === undefined ? null : Math.min(10, Math.max(1, Math.ceil(c.rating))));
const runtimeOf = (c: Card) => (c.duration ? (RUNTIMES.find((m) => (c.duration ?? 0) <= m * 60) ?? null) : null);

const among = <T>(wanted: readonly T[] | undefined, value: T) => !wanted?.length || wanted.includes(value);
export function filterCards(cards: readonly Card[], f: Filters): Card[] {
  const kept = cards.filter(
    (c) =>
      (!f.type || c.type === f.type) &&
      (f.anyGenre && f.genres?.length ? f.genres.some((g) => c.genres.includes(g)) : (f.genres ?? []).every((g) => c.genres.includes(g))) &&
      (f.watched === undefined || c.played === f.watched) &&
      among(f.letters, letterOf(c)) && among(f.decades, decadeOf(c)) && among(f.ratings, ratingOf(c)) && among(f.runtimes, runtimeOf(c)),
  );
  return f.sort ? sortCards(kept, f.sort, f.descending) : kept;
}

export interface Facet<T> { value: T; count: number }
export interface Facets {
  watched: Facet<boolean>[];
  letters: Facet<string>[];
  genres: Facet<string>[];
  decades: Facet<number | null>[];
  ratings: Facet<number | null>[];
  runtimes: Facet<number | null>[];
}
/**
 * Every value found in `cards`, with how many titles choosing it would show beside the other
 * filters. Values that would show none stay, with 0, so the list does not jump about.
 */
export function facetsOf(cards: readonly Card[], f: Filters): Facets {
  const count = <T>(without: Filters, valuesOf: (c: Card) => readonly T[], order: (a: T, b: T) => number): Facet<T>[] => {
    const counts = new Map<T, number>(cards.flatMap(valuesOf).map((v) => [v, 0]));
    for (const c of filterCards(cards, without)) for (const v of valuesOf(c)) counts.set(v, (counts.get(v) ?? 0) + 1);
    return [...counts].map(([value, n]) => ({ value, count: n })).toSorted((a, b) => order(a.value, b.value));
  };
  // What is not known goes last.
  const down = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1);
  const up = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);
  const plainly = { ...f, sort: undefined } as Filters;
  return {
    watched: count({ ...plainly, watched: undefined }, (c) => [c.played], (a, b) => Number(a) - Number(b)),
    letters: count({ ...plainly, letters: [] }, (c) => [letterOf(c)], (a, b) => (a < b ? -1 : 1)),
    genres: count(f.anyGenre ? { ...plainly, genres: [] } : plainly, (c) => c.genres, (a, b) => a.localeCompare(b)),
    decades: count({ ...plainly, decades: [] }, (c) => [decadeOf(c)], down),
    ratings: count({ ...plainly, ratings: [] }, (c) => [ratingOf(c)], down),
    runtimes: count({ ...plainly, runtimes: [] }, (c) => [runtimeOf(c)], up),
  };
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

export const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '');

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

/** What to try in an empty search. The examples come from this library, so they all find something. */
export function searchIdeas(titles: readonly Card[]): { genres: string[]; examples: string[] } {
  const genres = [...new Set([...topGenres(titles), ...genreList(titles).map((g) => g.name)])].slice(0, 8);
  const [top = ''] = genres;
  const liked = titles.filter((c) => c.favourite || c.played).toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? ''))[0];
  const decades = new Map<number, number>();
  for (const c of titles) {
    if (c.type !== 'Movie' || !c.year || c.played || !c.genres.includes(top)) continue;
    const decade = Math.floor(c.year / 10) * 10;
    decades.set(decade, (decades.get(decade) ?? 0) + 1);
  }
  const decade = [...decades].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  return {
    genres,
    examples: [
      ...(liked ? [`Something like ${liked.title}`] : []), ...(top && decade ? [`Unwatched ${top.toLowerCase()} movies from the ${decade}s`] : []),
      'Friends on a trip that goes wrong, under 2 hours',
    ],
  };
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
export interface HistoryFilters {
  type?: Card['type'] | undefined;
  watchedWithin?: number | undefined;
  /** Days, like the one above. */
  addedWithin?: number | undefined;
}
/** Movies and shows watched or started, the latest first. */
export function historyOf(library: Pick<Library, 'titles' | 'finish' | 'next'>, f: HistoryFilters, now: number): Card[] {
  const latest = new Map(library.next.map((c) => [c.seriesId, c.lastPlayed]));
  const within = (date: string | undefined, days: number | undefined) => days === undefined || (!!date && now - Date.parse(date) <= days * DAY);
  return library.titles
    .filter((c) => c.played || c.position > 0 || latest.has(c.id))
    .map((c) => {
      const date = [c.lastPlayed ?? '', latest.get(c.id) ?? ''].toSorted().at(-1);
      return date ? { ...c, lastPlayed: date } : c;
    })
    .filter((c) => (!f.type || c.type === f.type) && within(c.lastPlayed, f.watchedWithin) && within(c.added, f.addedWithin))
    .toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? '') || name(a).localeCompare(name(b)));
}

/** Newest first; untouched for 30 days goes to the end, for 90 days off the home page. */
export function finishRow(cards: readonly Card[], now: number): Card[] {
  const age = (c: Card) => (now - Date.parse(c.lastPlayed ?? '1970-01-01')) / DAY;
  const recent = cards.filter((c) => age(c) < 90).toSorted((a, b) => age(a) - age(b));
  return [...recent.filter((c) => age(c) < 30), ...recent.filter((c) => age(c) >= 30)].slice(0, 12);
}

/** The Watch later queue from one title on: that title, and what follows it. */
export function queueFrom(later: readonly LaterItem[], id?: string): { id: string; queue: string[] } | undefined {
  const all = [...new Set(later.flatMap((l) => l.ids))];
  const [head, ...queue] = all.slice(id === undefined ? 0 : Math.max(0, all.indexOf(id)));
  return head === undefined ? undefined : { id: head, queue };
}

/** Genres of what the viewer finished, started or saved, most common first. */
export function topGenres(titles: readonly Card[]): string[] {
  const weight = new Map<string, number>();
  for (const c of titles) {
    const w = c.mine && c.mine < 3 ? 0 : (c.favourite ? 3 : 0) + (c.played ? 2 : 0) + (c.position ? 1 : 0) + (c.mine ? c.mine - 3 : 0);
    if (w) for (const g of c.genres) weight.set(g, (weight.get(g) ?? 0) + w);
  }
  return [...weight].toSorted((a, b) => b[1] - a[1]).map(([g]) => g);
}

const NOTHING: HomeParts = { picks: [], because: [], themes: [], fit: {} };

/**
 * The home page. `parts` comes from Core once the library has been learned; without it the rows come
 * from Jellyfin data alone. No title appears more than twice, apart from the viewer's own rows.
 */
export function homeRows(library: Library, now: number, parts: HomeParts = NOTHING): { hero: Card | undefined; heroWhy: string; rows: Row[] } {
  const titles = library.titles.filter((c) => !c.hidden);
  const byId = new Map(titles.map((c) => [c.id, c]));
  const cardsOf = (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  const fresh = (cards: Card[]) => cards.filter((c) => !c.played && !c.position);
  const unwatched = fresh(titles);
  const favourites = topGenres(titles);
  const taste = (c: Card) => {
    const fit = parts.fit[c.id];
    if (fit !== undefined) return fit * 10 + (c.rating ?? 5) * 0.3;
    return (c.rating ?? 5) + favourites.slice(0, 3).filter((g) => c.genres.includes(g)).length * 0.7 + (c.favourite ? 2 : 0) + (c.mine ? c.mine - 3 : 0);
  };
  const best = unwatched.toSorted((a, b) => taste(b) - taste(a));
  const picks = fresh(cardsOf(parts.picks.map((p) => p.id)));
  // Changes daily, not on every visit.
  const day = Math.floor(now / DAY);
  const pool = (picks.length ? picks : best).filter((c) => c.wide && c.overview).slice(0, picks.length ? 5 : 10);
  const hero = pool[day % (pool.length || 1)];
  const following = new Set(library.next.flatMap((c) => c.seriesId ?? []));
  // What is liked is not always watched: it may be saved, started, rated, or in a playlist of the viewer's.
  const did = (c: Card) => (c.played ? 'watched' : c.favourite ? 'saved' : c.position || following.has(c.id) ? 'started' : c.mine ? 'rated' : undefined);
  const named = parts.picks.find((p) => p.id === hero?.id)?.because;
  const seed = named === hero?.id ? undefined : byId.get(named ?? '');
  const how = seed && did(seed);
  const heroWhy = !picks.length ? 'Not watched yet' : seed ? `Top pick for you, because ${how ? `you ${how} ${seed.title}` : `${seed.title} is in your playlists`}` : 'Top pick for you';

  const started = library.lists.filter((l) => l.kind === 'collection').flatMap((l) => {
    const cards = cardsOf(l.items);
    const seen = cards.filter((c) => c.played);
    return seen.length && seen.length < cards.length ? [{ l, cards, seen, last: seen.map((c) => c.lastPlayed ?? '').toSorted().at(-1) ?? '' }] : [];
  }).toSorted((a, b) => b.last.localeCompare(a.last));

  const own: Row[] = [
    { id: 'finish', title: 'Finish watching', reason: 'Movies you started', shape: 'wide', cards: finishRow(library.finish, now) },
    { id: 'next', title: 'Continue watching', reason: 'Next episodes in series you follow', shape: 'wide', cards: library.next.slice(0, 20) },
    { id: 'later', title: 'Watch later', reason: 'Your queue, in order', shape: 'wide', cards: [...new Map(library.later.map((l) => [(l.next ?? l.card).id, l.next ?? l.card])).values()].slice(0, 20) },
    { id: 'picks', title: 'Top picks for you', reason: 'Based on what you watch and save', ai: true, shape: 'poster', cards: picks },
    { id: 'saved', title: 'From your list', reason: 'Saved, not watched yet', shape: 'poster', cards: titles.filter((c) => c.favourite && !c.played) },
  ];
  const because = parts.because.flatMap((b): Row[] => {
    const s = byId.get(b.seed);
    return s ? [{ id: `because:${s.id}`, title: `Because you ${s.favourite && !s.played ? 'saved' : 'watched'} ${s.title}`, ai: true, shape: 'poster', cards: fresh(cardsOf(b.items)) }] : [];
  });
  const themes = parts.themes.slice(0, 4).map((t): Row => ({
    id: `theme:${t.id}`, title: t.name, reason: t.description ?? 'Grouped by JellyMind from your library', ai: true, shape: 'poster',
    cards: fresh(cardsOf(t.items)).toSorted((a, b) => taste(b) - taste(a)),
  }));
  const genreRows = (favourites.length ? favourites : genreList(titles).map((g) => g.name)).slice(0, 4).map((g, i): Row => ({
    id: `genre:${g}`, title: g, shape: 'poster', cards: best.filter((c) => c.genres.includes(g)),
    ...(i === 0 && favourites.length ? { reason: 'Your most-watched genre' } : {}),
  }));
  const more: Row[] = [
    { id: 'new-movies', title: 'Recently added movies', shape: 'poster', cards: sortCards(titles.filter((c) => c.type === 'Movie'), 'added') },
    ...started.slice(0, 1).map(({ l, cards, seen }): Row => ({
      id: `collection:${l.id}`, title: `Next in ${l.title}`, reason: `You watched ${seen.length} of ${cards.length}`, shape: 'poster', cards: cards.filter((c) => !c.played),
    })),
    { id: 'new-shows', title: 'Recently added shows', shape: 'poster', cards: sortCards(titles.filter((c) => c.type === 'Series'), 'added') },
    Object.keys(parts.fit).length
      ? { id: 'gems', title: 'Hidden gems', reason: 'Well rated, not watched, close to your taste', shape: 'poster', cards: best.filter((c) => (c.rating ?? 0) >= 7) }
      : { id: 'rated', title: 'Well rated, not watched', shape: 'poster', cards: sortCards(unwatched.filter((c) => (c.rating ?? 0) >= 7), 'rating') },
    { id: 'short', title: 'Short on time', reason: 'Under 95 minutes', shape: 'poster', cards: best.filter((c) => c.type === 'Movie' && c.duration && c.duration < 95 * 60) },
    {
      id: 'again', title: 'Watch again', reason: 'You finished these a while ago', shape: 'poster',
      cards: titles.filter((c) => c.played && c.lastPlayed && now - Date.parse(c.lastPlayed) > 365 * DAY).toSorted((a, b) => (b.rating ?? 0) - (a.rating ?? 0)),
    },
  ];
  // Taken in turn, so two rows of the same kind are not next to each other.
  const mixed: Row[] = [];
  for (let i = 0; i < Math.max(because.length, themes.length, genreRows.length, more.length); i++) {
    for (const kind of [because, themes, more, genreRows]) if (kind[i]) mixed.push(kind[i] as Row);
  }

  const seen = new Map<string, number>();
  let before: Card[] = [];
  const rows = [...own, ...mixed].flatMap((row) => {
    const personal = row.shape === 'wide' || row.id === 'saved';
    const small = personal || row.id.startsWith('collection:');
    let cards = row.cards.filter((c) => small || (seen.get(c.id) ?? 0) < 2);
    // Neighbouring rows share at most a third of what is shown.
    if (!small) {
      const above = new Set(before.map((c) => c.id));
      let shared = 0;
      cards = cards.filter((c) => !above.has(c.id) || ++shared <= 3);
    }
    cards = cards.slice(0, 24);
    if (cards.length < (small ? 1 : 4)) return [];
    for (const c of cards) seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    before = cards.slice(0, 10);
    return [{ ...row, cards }];
  });
  return { hero, heroWhy, rows: rows.slice(0, 16) };
}

export const line = (c: Card, ...more: string[]): string => facts(c.year, ...more);

export interface LibraryRef { id: string; type: string | undefined }
/** Libraries of movies, shows, or both. */
export const watchable = <T extends LibraryRef>(libraries: readonly T[]): T[] =>
  libraries.filter((l) => l.type === undefined || l.type === 'movies' || l.type === 'tvshows');
