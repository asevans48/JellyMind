import { MOVIES_LIBRARY, SHOWS_LIBRARY, type MockItem, type MockList, type MockUser } from './library.ts';

/** The same numbers for the same seed. */
export function randomFrom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TICKS_PER_MINUTE = 600_000_000;
const id = (n: number) => n.toString(16).padStart(32, '0');
/** Stories by genre, so that titles are alike in groups, as in a real library. */
const STORIES: Record<string, string[]> = {
  'Sci-fi': ['the last crew of a mining station wakes beside a planet that is on no chart', 'a machine that dreams asks its maker for a name', 'settlers on a frozen moon lose contact with the ship that feeds them'],
  Drama: ['three siblings return to sell the house where their father still lives', 'a teacher loses her post and starts a school in a disused mill', 'an ageing boxer trains the son of the man who beat him'],
  Comedy: ['two rival caterers are booked for the same wedding', 'a night watchman pretends to be the museum director for a week', 'a family inherits a hotel with one guest who will not leave'],
  Thriller: ['a translator hears a plan she was not meant to understand', 'a courier has until dawn to give back a case he never opened', 'the only witness is a man who says he was somewhere else'],
  Mystery: ['a village wakes to find every clock stopped at the same minute', 'a retired inspector is sent letters by someone he buried', 'a painting changes a little every night it is locked away'],
  Romance: ['two pen friends work in the same office without knowing it', 'a widowed baker and a food critic share a long train ride', 'a pianist falls for the voice on the other side of the wall'],
  Crime: ['a safe maker is forced to break into his own best work', 'four old friends plan to rob the bank that ruined them', 'a harbour clerk finds that the cargo lists have been false for years'],
  Adventure: ['a map sewn into a coat leads two cousins across the mountains', 'a sailor crosses the southern sea on a boat made of doors', 'the river that no one has followed to its end turns back'],
  Horror: ['something in the cellar has learned to speak like the children', 'the fog comes in every ninth year and takes one house', 'a sound recordist plays back a silence that is not empty'],
  Family: ['a girl hides a very small giant in the school greenhouse', 'a lost dog leads a whole street on a chase through the fair', 'a grandfather builds a flying machine out of kitchen chairs'],
  Western: ['a widow rides into a frontier town to collect a debt of honour', 'the railway reaches a valley where nobody wants it', 'an outlaw is made sheriff by mistake and takes to it'],
  History: ['a printer smuggles forbidden books through a city under siege', 'the queen\'s physician must choose whom to save', 'a surveyor draws the border that will divide his own village'],
};
const GENRES = Object.keys(STORIES);
const ENDINGS = ['Nothing they were told turns out to be true', 'By the end of the week only one of them can stay', 'What starts as a favour becomes the work of a lifetime', 'The answer has been in the house all along', 'The longer it lasts, the less anyone wants it to end', 'It takes a stranger to say what everybody knows'];
const WORDS = ['Lantern', 'Orchard', 'Signal', 'Winter', 'Harbour', 'Mirror', 'Engine', 'Garden', 'Ferry', 'Archive', 'Bridge', 'Compass', 'Carnival', 'Quarry', 'Beacon', 'Ledger', 'Tunnel', 'Parade', 'Observatory', 'Letter'];
const START = ['Vor', 'Cael', 'Mar', 'Thes', 'Ord', 'Quen', 'Bel', 'Dro', 'Fen', 'Gal', 'Hest', 'Jor', 'Kel', 'Lom', 'Nym', 'Pel', 'Ros', 'Sar', 'Tul', 'Wex'];
const MIDDLE = ['a', 'e', 'i', 'o', 'u', 'ande', 'eri', 'ola', 'umi', 'ath'];
const END = ['mor', 'wick', 'stad', 'vane', 'dun', 'lith', 'rin', 'quist', 'holm', 'nara', 'bek', 'sund'];
const FIRST = ['Adra', 'Bren', 'Cosima', 'Davor', 'Elke', 'Fintan', 'Greta', 'Hakon', 'Ilse', 'Joren', 'Katya', 'Lorcan', 'Mirela', 'Nils', 'Orla', 'Petra', 'Quill', 'Runa', 'Stellan', 'Tamsin', 'Ulf', 'Vesna', 'Wim', 'Yara', 'Zoltan'];
const TAGS = ['small town', 'winter', 'train', 'siblings', 'revenge', 'lighthouse', 'heist', 'space travel', 'road trip', 'based on a play', 'neo-noir', 'boarding school', 'harbour', 'friendship'];
const FOR_MOVIES = ['G', 'PG', 'PG', 'PG-13', 'PG-13', 'PG-13', 'R', 'R'];
const FOR_SHOWS = ['TV-Y7', 'TV-PG', 'TV-14', 'TV-14', 'TV-MA'];

export interface LargeLibrary {
  titles: MockItem[];
  lists: MockList[];
  /** Names on it, for searches. */
  people: string[];
  genres: string[];
}
/**
 * An invented library of a real one's size: 40% movies, 3% shows, and the rest episodes. Every name has an invented word
 * in it. The same `seed` gives the same library, also in another process.
 */
export function largeLibrary({ titles: size, seed = 1 }: { titles: number; seed?: number }): LargeLibrary {
  const next = randomFrom(seed);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)] as T;
  const word = () => `${pick(START)}${pick(MIDDLE)}${pick(END)}`;
  const people = Array.from({ length: Math.max(40, Math.round(size / 8)) }, () => `${pick(FIRST)} ${word()}`);
  const story = (genre: string, place: string) => `In ${place}, ${pick(STORIES[genre] as string[])}. ${pick(ENDINGS)}, and ${pick(people)} is the first to see it. ${pick(ENDINGS)}.`;
  const name = (): string => {
    const [w, place] = [pick(WORDS), word()];
    return pick([`The ${w} of ${place}`, `${place}`, `${place} ${w}`, `A ${w} for ${place}`, `Beyond ${place}`]);
  };
  let n = 0x100000;
  const common = (libraryId: string, ratings: readonly string[]) => {
    const genres = [...new Set([pick(GENRES), ...(next() < 0.6 ? [pick(GENRES)] : [])])];
    return {
      Id: id(n++), Name: name(), libraryId, ProductionYear: 1960 + Math.floor(next() ** 0.5 * 66), Genres: genres, CommunityRating: Math.round((4 + next() * 5) * 10) / 10,
      OfficialRating: pick(ratings), Overview: story(genres[0] as string, word()), Tags: next() < 0.5 ? [pick(TAGS), pick(TAGS)] : [],
      DateCreated: new Date(Date.UTC(2020, 0, 1) + next() * 6 * 365 * 86_400_000).toISOString(),
      People: Array.from({ length: 6 }, (_, i) => ({ Name: pick(people), Type: i < 4 ? 'Actor' : i < 5 ? 'Director' : 'Writer', Role: i < 4 ? 'Lead' : '' })),
    };
  };
  const movies = Array.from({ length: Math.round(size * 0.4) }, (): MockItem => ({ ...common(MOVIES_LIBRARY, FOR_MOVIES), Type: 'Movie', RunTimeTicks: Math.round(75 + next() * 90) * TICKS_PER_MINUTE }));
  const shows = Array.from({ length: Math.max(1, Math.round(size * 0.03)) }, (): MockItem => ({ ...common(SHOWS_LIBRARY, FOR_SHOWS), Type: 'Series' }));
  const episodes = Array.from({ length: Math.max(0, size - movies.length - shows.length) }, (_, i): MockItem => {
    const show = shows[i % shows.length] as MockItem;
    const at = Math.floor(i / shows.length);
    return {
      Id: id(n++), Name: `${pick(WORDS)} in ${word()}`, Type: 'Episode', libraryId: SHOWS_LIBRARY, SeriesId: show.Id, SeriesName: show.Name, ParentIndexNumber: Math.floor(at / 10) + 1, IndexNumber: (at % 10) + 1,
      RunTimeTicks: 45 * TICKS_PER_MINUTE, Overview: story(show.Genres?.[0] ?? 'Drama', word()), DateCreated: show.DateCreated,
    };
  });
  const lists = Array.from({ length: Math.min(30, Math.ceil(movies.length / 20)) }, (_, i): MockList => ({
    Id: id(0x50000 + i), Name: `The ${word()} Films`, Type: 'BoxSet', items: [...new Set(Array.from({ length: 5 }, () => pick(movies).Id))],
  }));
  return { titles: [...movies, ...shows, ...episodes], lists, people, genres: GENRES };
}

/** What each kind of viewer may see. The first sees everything. */
const ACCESS: { ratings?: string[]; libraries?: string[] }[] = [
  {},
  { ratings: ['G', 'PG', 'PG-13', 'TV-Y7', 'TV-PG', 'TV-14'] },
  { libraries: [MOVIES_LIBRARY] },
  { ratings: ['G', 'PG', 'TV-Y7', 'TV-PG'] },
];
/** Viewers named viewer1, viewer2 and so on. Every fourth has the same access. */
export function manyUsers(count: number, titles: readonly MockItem[]): MockUser[] {
  const ratingOf = new Map(titles.map((t) => [t.Id, t.OfficialRating]));
  const hidden = ACCESS.map(({ ratings, libraries }) => new Set(titles.flatMap((t) =>
    (libraries && !libraries.includes(t.libraryId)) || (ratings && !ratings.includes(ratingOf.get(t.SeriesId ?? t.Id) ?? '')) ? [t.Id] : [])));
  return Array.from({ length: count }, (_, i) => ({
    id: id(0x20000 + i), username: `viewer${i + 1}`, password: `viewer${i + 1}`, hidden: hidden[i % ACCESS.length] as Set<string>, libraries: ACCESS[i % ACCESS.length]?.libraries,
  }));
}
