import { isBusy, type Asks } from '@jellymind/ai';
import { GENRE_WORDS, readControl, readWithout, type Reading } from '@jellymind/app-logic';
import { AskedPlanSchema, EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import type { TitleIndex } from './text.ts';
import { plain } from './text.ts';

/** Names a prompt can refer to. */
export interface Vocabulary {
  genres: readonly string[];
  /** Lower case to the spelling in the library. */
  people: ReadonlyMap<string, string>;
  /** The viewer's collections and playlists. */
  lists: readonly string[];
  titles: TitleIndex;
}

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, 'an': 1, 'a': 1, thirty: 30, forty: 40, 'forty five': 45, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, 'a hundred': 100, 'one hundred': 100 };
const DECADES: Record<string, number> = { twenties: 1920, thirties: 1930, forties: 1940, fifties: 1950, sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990 };
/** What is left when everything else was understood. Alone they mean nothing. */
const FILLER = new Set(
  ('a an the some any something anything nothing stuff me us i we want wanna to watch see show find get give please can could you put on in of from with and or but that ' +
    'which is are for my tonight now let lets have has good great nice movie movies film films series shows tv title titles ones only just about but starring by').split(' '),
);

/**
 * Reads a prompt without a language model, in well under a millisecond: commands, then filters
 * such as genres, years and names. The rest is what the title should be about.
 */
export function readPrompt(text: string, vocabulary: Vocabulary, now = new Date()): Reading {
  return read(text, vocabulary, now, true);
}
/** `whole` is off for the part in front of a "no", which has none of its own left. */
function read(text: string, vocabulary: Vocabulary, now: Date, whole: boolean): Reading {
  const said = text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  const command = readCommand(said, vocabulary);
  if (command && command.plan.intent !== 'similar_to') return command;
  // Someone typing a name is not describing anything.
  const named = vocabulary.titles.find(said, { limit: 1 })[0];
  if (named && named.score >= 0.95) return { plan: { ...EMPTY_PLAN, lexicalQuery: said }, sure: true };

  // First, so that what is not wanted is not taken for a wish.
  const less = whole ? readWithout(said, vocabulary.genres, vocabulary.people, (before) => read(before, vocabulary, now, false).sure) : undefined;
  const like = less ? readCommand(less.rest, vocabulary) : command;
  const plan = structuredClone(like?.plan.intent === 'similar_to' ? like.plan : EMPTY_PLAN);
  const { filters } = plan;
  if (less) {
    plan.avoid = less.avoid;
    if (less.short) filters.maxRuntimeMinutes = 120;
  }
  if (like?.plan.intent === 'similar_to') {
    filters.notGenres = less?.notGenres ?? [];
    filters.notPeople = less?.notPeople ?? [];
    if (less?.type) filters.types = [less.type];
    return { plan, sure: less?.sure ?? true };
  }
  const wanted = less?.rest ?? said;
  let rest = ` ${wanted.toLowerCase().replace(/[,;:"“”]/g, ' ').replace(/\bsci-fi\b/g, 'sci fi').replace(/\s+/g, ' ')} `;
  const take = (pattern: RegExp, use: (m: RegExpExecArray) => void): boolean => {
    const m = pattern.exec(rest);
    if (!m) return false;
    use(m);
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ');
    return true;
  };
  const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  for (const list of vocabulary.lists) {
    const name = quote(list.toLowerCase());
    if (take(new RegExp(` (?:from |in |on )?(?:the |my )?${name}(?: (?:collection|playlist|list))(?= )`), () => (filters.list = list))) break;
  }
  void (take(/ (?:that are |ones? )?(?:from|in|on) my (?:list|saved|favou?rites|watch ?list)(?= )/, () => (filters.savedOnly = true)) ||
    take(/ (?:my )?(?:saved|favou?rited?)(?= (?:movies|shows|films|titles|series|ones) )/, () => (filters.savedOnly = true)));
  void (take(/ (?:that )?(?:i|we) (?:have ?n['’]?t|have not|never) (?:yet )?(?:seen|watched)(?: yet| before)?(?= )/, () => (filters.unwatchedOnly = true)) ||
    take(/ (?:unwatched|unseen|not watched|new to me)(?= )/, () => (filters.unwatchedOnly = true)));

  // Times
  void (take(/ (?:that(?:'s| is| are) )?(?:under|less than|shorter than|no more than|at most|within|up to|max) (\d+|a hundred|one hundred|an?|one|two|three|four|thirty|forty five|forty|fifty|sixty|seventy|eighty|ninety)(?: and a half)? ?(hours?|hrs?|h|minutes?|mins?|m)( and a half)?(?= )/, (m) => {
    const n = NUMBERS[m[1] as string] ?? Number(m[1]);
    filters.maxRuntimeMinutes = m[2]?.startsWith('h') ? n * 60 + (m[0].includes(' and a half') ? 30 : 0) : n;
  }) || take(/ short (?=(?:movies?|films?|ones?|something) )/, () => (filters.maxRuntimeMinutes = 95)));

  // Years
  const year = now.getFullYear();
  const between = (from: number | null, to: number | null) => {
    filters.yearFrom = from;
    filters.yearTo = to;
  };
  const decade = (d: string) => (d.length === 4 ? Number(d) : Number(d) >= 30 ? 1900 + Number(d) : 2000 + Number(d));
  void (take(/ (?:from )?between (\d{4}) and (\d{4})(?= )/, (m) => between(Number(m[1]), Number(m[2]))) ||
    take(/ (?:(early|mid|late)[ -])?(?:from |in )?(?:the )?(?:(early|mid|late)[ -])?'?(\d{4}|\d{2})['’]?s(?= )/, (m) => {
      const d = decade(m[3] as string);
      const part = m[1] ?? m[2];
      between(d + (part === 'late' ? 6 : part === 'mid' ? 3 : 0), d + (part === 'early' ? 4 : part === 'mid' ? 7 : 9));
    }) ||
    take(new RegExp(` (?:from |in )?(?:the )?(${Object.keys(DECADES).join('|')})(?= )`), (m) => between(DECADES[m[1] as string] as number, (DECADES[m[1] as string] as number) + 9)) ||
    take(/ (?:made |released |from )?(?:before|older than|until) (\d{4})s?(?= )/, (m) => between(null, Number(m[1]) - 1)) ||
    take(/ (?:made |released |from )?(?:after|newer than) (\d{4})(?= )/, (m) => between(Number(m[1]) + 1, null)) ||
    take(/ (?:made |released |from )?since (\d{4})(?= )/, (m) => between(Number(m[1]), null)) ||
    take(/ (?:from |in |made in |released in )(\d{4})(?= )/, (m) => between(Number(m[1]), Number(m[1]))) ||
    take(/ (?:from )?this year(?= )/, () => between(year, year)) || take(/ (?:from )?last year(?= )/, () => between(year - 1, year - 1)));

  // Order
  take(/ (?:rated|rating) (?:over|above|at least) (\d(?:\.\d)?)(?= )/, (m) => (filters.minRating = Number(m[1])));
  void (take(/ (?:the )?(?:highest|best|top)[ -]rated(?= )/, () => (plan.sort = 'rating')) || take(/ (?:the )?best(?= )/, () => (plan.sort = 'rating')) ||
    take(/ (?:the )?(?:newest|latest|most recent|recently added)(?= )/, () => (plan.sort = 'newest')) || take(/ (?:the )?shortest(?= )/, () => (plan.sort = 'runtime')));

  // Names. The longest first, so a full name is not read as a genre.
  const words = rest.trim().split(' ');
  for (let size = Math.min(4, words.length); size > 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const person = vocabulary.people.get(words.slice(i, i + size).join(' ').replace(/['’]s$/, ''));
      if (person && take(new RegExp(` (?:(?:starring|with|by|from|directed by|featuring) )?${quote(words.slice(i, i + size).join(' '))}(?= )`), () => filters.people.push(person))) i += size - 1;
    }
  }
  for (const g of vocabulary.genres) {
    const own = plain(g);
    for (const w of [...(GENRE_WORDS[g] ?? []), own, `${own}s`].toSorted((a, b) => b.length - a.length)) {
      if (take(new RegExp(` ${quote(w)}(?= )`), () => filters.genres.push(g))) break;
    }
  }
  const [movies, shows] = [/ (?:movies?|films?)(?= )/, / (?:tv shows?|tv series|shows|series|sitcoms?)(?= )/];
  const m = take(movies, () => {});
  // The word is also what one says to be shown something.
  const s = take(shows, () => {}) || take(/(?<=\S)(?<! (?:you|please|to|and|can|could|just|will)) show(?= )(?! me )/, () => {});
  if (less?.type) filters.types = [less.type];
  else if (m !== s) filters.types = [m ? 'Movie' : 'Series'];
  // "funny movies" is a genre in full, so its last word was taken with it.
  else if (!m && !filters.types.length && / movies? /.test(` ${wanted.toLowerCase()} `) && filters.genres.length) filters.types = ['Movie'];

  // What is asked for as well stays: "horror, but not too scary".
  filters.notGenres = less?.notGenres.filter((g) => !filters.genres.includes(g)) ?? [];
  filters.notPeople = less?.notPeople.filter((p) => !filters.people.includes(p)) ?? [];

  const left = rest.trim().split(' ').filter((w) => w && !FILLER.has(w));
  if (left.length) plan.semanticQuery = less || hasFilters(plan) ? tidy(rest) : said;
  return { plan, sure: !left.length && (less?.sure ?? true) };
}
const tidy = (s: string) => s.trim().replace(/^(?:(?:show|find|get|give|me|us|a|an|the|some|any|one|ones|something|anything|i want|to watch|and|with|about|that|is|are) )+/, '').replace(/(?: (?:and|with|about|from|in|that|is|are|a|the))+$/, '');

export const hasFilters = ({ filters: f, sort }: QueryPlan): boolean =>
  f.types.length + f.genres.length + f.notGenres.length + f.people.length + f.notPeople.length > 0 || f.unwatchedOnly || f.savedOnly || sort !== 'relevance' ||
  [f.yearFrom, f.yearTo, f.maxRuntimeMinutes, f.minRating, f.list].some((x) => x !== null);

function readCommand(said: string, { titles, lists }: Vocabulary): Reading | undefined {
  const intent = (kind: QueryPlan['intent'], referenceTitle: string | null): Reading => ({ plan: { ...EMPTY_PLAN, intent: kind, referenceTitle }, sure: true });
  const known = (name: string) => (titles.find(name, { limit: 1, atLeast: 0.55 })[0] ?? undefined) !== undefined;
  let m = /^(?:play |watch |start )?(?:the )?next episode of (.+)$/i.exec(said) ?? /^(?:continue|keep watching|carry on with) (.+)$/i.exec(said);
  if (m?.[1] && known(m[1])) return intent('continue_series', m[1]);
  m = /^(?:resume|finish|go on with) (.+)$/i.exec(said);
  if (m?.[1] && known(m[1])) return intent('resume', m[1]);
  m = /^(?:(?:show|find|give) me )?(?:(?:something|movies?|films?|shows?|titles?|more|anything) )?(?:more like|similar to|like) (.+)$/i.exec(said);
  if (m?.[1] && !/^(?:this|that|it)$/i.test(m[1]) && known(m[1])) return intent('similar_to', m[1]);
  m = /^(?:play|watch|start|put on) (.+)$/i.exec(said);
  if (m?.[1]) {
    const list = lists.find((l) => plain(m?.[1] ?? '').replace(/^(?:my|the) /, '').replace(/ (?:playlist|collection|list)$/, '') === plain(l));
    if (list) return { plan: { ...EMPTY_PLAN, intent: 'play', filters: { ...EMPTY_PLAN.filters, list } }, sure: true };
    if (known(m[1])) return intent('play', m[1]);
  }
  return readControl(said) ? intent('control', null) : undefined;
}

const system = (v: Vocabulary, now: Date) => `Turn a request to a home movie and TV app into a query plan.
Known genres: ${v.genres.join(', ')}.
Known lists: ${v.lists.length ? v.lists.join('; ') : 'none'}.
Use only known genres and lists. Use null, false or an empty list for anything the request does not mention.
Never guess: a mood is not a genre, and a filter nobody asked for hides the right answer.
Intents: play = start a named title now; resume = carry on something half watched;
continue_series = the next episode of a named series; similar_to = titles like a named one;
control = a command to the player, such as pause, skip or subtitles; question = asks for a fact; search = everything else.
referenceTitle is the title the request names, for play, resume, continue_series and similar_to.
semanticQuery holds mood, theme or plot, as a short description of the title being looked for. Leave out what a filter already says, and never write there what the request does not want.
notGenres holds genres the request does not want: "no horror", "anything but musicals", "comedies without animation".
avoid holds moods or themes it does not want, one or two words each and without "not" or "too": "not too dark" gives "dark", "nothing sad" gives "sad", "no clowns" gives "clowns".
"nothing scary" goes in both when Horror is a known genre: notGenres "Horror" and avoid "scary".
Both stay empty unless the request itself says no, not, nothing, without, except or less. Never add the opposite of a wish: "something cheerful" avoids nothing.
Lengths, ages and what was watched are filters and are never avoided: "not too long" is maxRuntimeMinutes 120, "nothing old" is yearFrom, "not seen yet" is unwatchedOnly.
people holds full names of actors and directors. notPeople holds those the request does not want, and they are then not in people: "nothing with Ann Lee", "no Ann Lee movies". A role nobody is named for, as in "a man with no name", is a plot. lexicalQuery holds a title the request names in a search.
Today is ${now.toISOString().slice(0, 10)}.`;

/** Asks the language model. Undefined when it fails twice, and then the first reading stands. */
export async function planPrompt(text: string, llm: Asks, v: Vocabulary, options: { signal?: AbortSignal; now?: Date } = {}): Promise<QueryPlan | undefined> {
  const { signal, now = new Date() } = options;
  for (let i = 0; i < 2; i++) {
    try {
      const plan = await llm.chatJson({ system: system(v, now), user: text, name: 'query_plan', schema: AskedPlanSchema, ...(signal ? { signal } : {}) });
      return checked(plan, v);
    } catch (e) {
      signal?.throwIfAborted();
      // It has waited long enough already.
      if (isBusy(e)) return undefined;
    }
  }
  return undefined;
}
/** Said of a length, an age or what was watched, which the filters hold. */
const FILTERED = /^(?:(?:long|short|old|new|recent|seen|watched|unwatched)(?:er)?|\d.*)$/;
/** A search by meaning does not know "not": "a detective, not dark" finds dark ones. */
const withoutNo = (s: string | null) => s?.replace(/(?:^|,? (?:but |and )?)\b(?:not|no|nothing|without)\b[^,.;]*/gi, '').replace(/^[ ,.;]+/, '').trim() || null;
/** Keeps only names that exist, so an invented one cannot empty the results. */
function checked(plan: QueryPlan, v: Vocabulary): QueryPlan {
  const match = (all: readonly string[], name: string | null) => (name ? all.find((x) => plain(x) === plain(name)) : undefined);
  const f = plan.filters;
  const strangers = f.people.filter((p) => !v.people.has(p.toLowerCase()) && !f.notPeople.includes(p));
  const genre = (g: string) => match(v.genres, g) ?? v.genres.find((k) => (GENRE_WORDS[k] ?? []).includes(plain(g)));
  const genres = f.genres.flatMap((g) => genre(g) ?? []);
  // A genre that is asked for is not left out as well. One the library does not know may still be a theme.
  const notGenres = f.notGenres.flatMap((g) => genre(g) ?? []).filter((g) => !genres.includes(g));
  const words = (s: string) => s.toLowerCase().replace(/^(?:(?:not|no|nothing|too|very|so|anything|any|a|an|the) )+/, '').replace(/[.,!]+$/, '').trim();
  const avoid = [...plan.avoid, ...f.notGenres.filter((g) => !genre(g))].map(words).filter((w) => w && w.length <= 40 && !FILTERED.test(w) && !v.people.has(w.replace(/^(?:with|starring|by|from) /, '')));
  // A model likes to note whoever is named as wanted too, or as a theme to avoid.
  const unwanted = [...f.notPeople.map((p) => p.toLowerCase().trim()), ...plan.avoid.map(words)];
  const notPeople = [...new Set(unwanted.map((w) => w.replace(/^(?:with|starring|by|from) /, '')).flatMap((p) => v.people.get(p) ?? []))];
  const positive = (n: number | null) => (n !== null && n > 0 ? n : null);
  return {
    ...plan,
    // An actor nobody in the library matches is still worth looking for in the text.
    semanticQuery: [notGenres.length + avoid.length + f.notPeople.length ? withoutNo(plan.semanticQuery) : plan.semanticQuery, ...strangers].filter(Boolean).join(', ') || null,
    lexicalQuery: plan.lexicalQuery || null, referenceTitle: plan.referenceTitle || null,
    avoid: [...new Set(avoid)].slice(0, 5),
    filters: {
      ...f, genres: [...new Set(genres)], notGenres: [...new Set(notGenres)], people: f.people.flatMap((p) => v.people.get(p.toLowerCase()) ?? []).filter((p) => !notPeople.includes(p)), notPeople,
      types: [...new Set(f.types)], list: match(v.lists, f.list) ?? null,
      yearFrom: positive(f.yearFrom), yearTo: positive(f.yearTo), maxRuntimeMinutes: positive(f.maxRuntimeMinutes), minRating: positive(f.minRating),
    },
  };
}
