import type { ChannelRules } from './channels.ts';
import { GENRE_WORDS, KNOWN_GENRES } from './genres.ts';
import { RUNTIMES } from './library.ts';
import { readWithout, type Without } from './without.ts';

/** What was said about the titles of a channel, as rules. */
export interface Wish {
  rules: ChannelRules;
  unwatched?: true;
  /** Genres that should not be on it. */
  notGenres?: string[];
  /** Moods and themes that should not, for which a channel has no rule. */
  avoid?: string[];
  /** What no rule covers, as it was said. */
  left: string;
  /** Where a rule is not quite what was said. */
  notes: string[];
}

/** Words for genres that only mean one beside another word: "scary shows". */
const ALSO: Record<string, string[]> = {
  Comedy: ['funny', 'sitcom', 'sitcoms', 'romcom', 'romcoms'], Romance: ['romantic', 'romcom', 'romcoms'], Horror: ['scary'], Animation: ['anime'], Family: ['kids', 'childrens'],
  Mystery: ['whodunnits', 'whodunits'],
};
const DECADES = ['twenties', 'thirties', 'forties', 'fifties', 'sixties', 'seventies', 'eighties', 'nineties'];
const FILLER = new Set(
  ('a an the some any all every anything something nothing but stuff things me us my our i we to watch and or with of in on from for about by that this which is are was were have has just only ' +
    'good great nice movie movies film films show shows series tv title titles channel channels please').split(' '),
);
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').replace(/[-"“”:;.!?]/g, ' ').replace(/\s+/g, ' ').trim();

/** Genres, moods and the like that a channel is asked to do without. Undefined when there are none. `names` knows a title, which may stand before them. */
export const wishWithout = (text: string, genres: readonly string[] = KNOWN_GENRES, names: (before: string) => boolean = () => false): Without | undefined =>
  // The library's own spelling last, since that one counts.
  readWithout(text, [...KNOWN_GENRES.filter((g) => !genres.includes(g)), ...genres], new Map(), (before) => !wanted(before, genres).left || names(before));

/** Reads genres, decades, kinds, lengths, "unwatched" and "no …" from plain words. `genres` are those of the library. */
export function readWish(text: string, genres: readonly string[] = KNOWN_GENRES): Wish {
  // First, so that what is not wanted is not taken for a wish.
  const less = wishWithout(text, genres);
  if (!less) return wanted(text, genres);
  const wish = wanted(less.rest, genres);
  const { rules } = wish;
  // What is asked for as well stays: "horror, but not too scary".
  const notGenres = less.notGenres.filter((g) => !rules.genres?.includes(g));
  return {
    ...wish, ...(notGenres.length ? { notGenres } : {}), ...(less.avoid.length ? { avoid: less.avoid } : {}),
    rules: { ...rules, ...(less.type ? { type: less.type } : {}), ...(less.short && !rules.runtimes ? { runtimes: RUNTIMES.filter((r) => r <= 120) } : {}) },
  };
}

function wanted(text: string, genres: readonly string[]): Wish {
  const wish: Wish = { rules: {}, left: '', notes: [] };
  const { rules, notes } = wish;
  let rest = ` ${flat(text).replace(/,/g, ' , ').replace(/\s+/g, ' ')} `;
  const take = (pattern: string, use: (m: RegExpExecArray) => void = () => {}): boolean => {
    const m = new RegExp(` ${pattern}(?= )`).exec(rest);
    if (!m) return false;
    use(m);
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ');
    return true;
  };

  if (take('(?:that )?(?:i|we) (?:havent|have not|have never|never) (?:yet )?(?:seen|watched)(?: yet| before)?') || take('(?:unwatched|unseen|not watched|new to me)')) wish.unwatched = true;
  take('(?:that are |thats )?(?:under|less than|shorter than|no longer than|at most|up to) (\\d+|an|one|two) ?(hours?|hrs?|minutes?|mins?)', ([, n = '', unit = '']) => {
    const minutes = ({ an: 1, one: 1, two: 2 }[n] ?? Number(n)) * (unit.startsWith('h') ? 60 : 1);
    const fit = RUNTIMES.filter((r) => r <= minutes);
    if (!fit.length) fit.push(RUNTIMES[0] as number);
    if (fit.at(-1) !== minutes && Number.isFinite(fit.at(-1))) notes.push(`Channels go by ranges of length, so it takes titles up to ${fit.at(-1)} minutes`);
    rules.runtimes = fit.filter(Number.isFinite);
  });

  const YEARS = `(?:(?:19|20)?\\d0s|(?:19|20)\\d\\d|${DECADES.join('|')})`;
  // "Nothing from the 80s" would otherwise ask for them.
  if (take(`(?:(?:,|but|and) )*(?:no|not|nothing|without|except|excluding) (?:(?:from|in|of|the|movies|films|shows) )*${YEARS}(?: (?:or|and|,) (?:the )?${YEARS})*`)) notes.push('A channel cannot leave out years, so that part was not used');
  const decades = new Set<number>();
  const of = (d: string) => (d.length === 4 ? Number(d) : Number(d) >= 30 ? 1900 + Number(d) : 2000 + Number(d));
  const before = '(?:(?:and|or|,) )*(?:from |in |of |made in )?(?:the )?';
  while (take(`${before}(?:(early|mid|late) )?(?:the )?((?:19|20)?\\d0)s`, ([, part, d = '']) => {
    decades.add(of(d));
    if (part) notes.push(`Channels go by whole decades, so “${part} ${d}s” became the ${of(d)}s`);
  }));
  while (take(`${before}(${DECADES.join('|')})`, ([, name = '']) => decades.add(1920 + 10 * DECADES.indexOf(name))));
  while (take(`${before}((?:19|20)\\d\\d)`, ([, year = '']) => {
    const decade = Math.floor(Number(year) / 10) * 10;
    decades.add(decade);
    notes.push(`Channels go by whole decades, so ${year} became the ${decade}s`);
  }));
  if (decades.size) rules.decades = [...decades].toSorted((a, b) => a - b);

  // The longest first, so that "science fiction" is not read as another genre with a word left over.
  const names = [...new Set([...genres, ...KNOWN_GENRES])];
  const words = new Map<string, string[]>();
  for (const g of names) for (const w of [flat(g), `${flat(g)}s`, ...(GENRE_WORDS[g] ?? []), ...(ALSO[g] ?? [])]) words.set(w, [...(words.get(w) ?? []), g]);
  const found = new Set<string>();
  const sitcom = / sitcoms? /.test(rest);
  const joined = / (?:and|or|,) /.test(rest);
  // "Kids movies" is one of them, and still about movies.
  const movies = / (?:movies?|films?) /.test(rest);
  const shows = / (?:shows?|series|programmes?) /.test(rest.replace(/ (?:game|talk) shows? /g, ' ')) || sitcom;
  for (const [w, all] of [...words].toSorted(([a], [b]) => b.length - a.length)) while (take(quote(w))) for (const g of all) found.add(g);
  if (found.size) rules.genres = names.filter((g) => found.has(g));
  // "Comedies and dramas" are either. A "romantic comedy" is both.
  if (found.size > 1 && joined) rules.anyGenre = true;
  if (movies !== shows) rules.type = movies ? 'Movie' : 'Series';

  const left = rest.replaceAll(',', ' ').trim().split(/\s+/);
  while (left.length && FILLER.has(left[0] ?? '')) left.shift();
  while (left.length && FILLER.has(left.at(-1) ?? '')) left.pop();
  wish.left = left.join(' ');
  return wish;
}
/** Whether a wish says anything at all. */
export const hasRules = (r: ChannelRules): boolean => !!r.type || [r.genres, r.decades, r.ratings, r.runtimes].some((x) => x?.length);
