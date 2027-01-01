import { audienceOf } from './audience.ts';
import { addedBy } from './genres.ts';
import { filterCards, search, sortCards, type Filters } from './library.ts';
import { episodeCode, facts, left, runtime, span } from './format.ts';
import type { Card } from './types.ts';

/** What a rule channel plays. Without a type it is movies and shows. */
export type ChannelRules = Pick<Filters, 'type' | 'genres' | 'anyGenre' | 'decades' | 'ratings' | 'runtimes'>;
export interface ChannelSettings {
  title: string;
  /** The order comes from it. Another number is another order. */
  seed: number;
  /** Only what has not been watched. Without it, a finished show starts again. */
  unwatched?: boolean | undefined;
  /** How like its titles another has to be to join them. Normal when it is not set. */
  reach?: Reach | undefined;
  /** Movies and shows the viewer took off this channel. */
  without?: string[] | undefined;
  /** Genres kept off it, also of titles added to the library later. Titles the channel starts from stay: the viewer named those. */
  notGenres?: string[] | undefined;
}
export type Reach = 'close' | 'normal' | 'wide';
/**
 * What a channel starts from: titles, which with `alike` bring the titles most like them, or rules.
 * Either way what is on it is worked out afresh each time.
 */
export type ChannelTitles = { items: string[]; alike?: boolean | undefined; rules?: undefined } | { rules: ChannelRules; items?: undefined; alike?: undefined };
export type ChannelDraft = ChannelSettings & ChannelTitles & { id?: string | undefined };
export type Channel = ChannelDraft & { id: string };

/** The most entries lined up at a time. What follows is worked out when it is needed. */
export const LINEUP = 40;
/** The most titles that join those a channel starts from: with an episode or movie of each, about a day before anything comes round again. */
export const ALIKE = 24;
/**
 * How like a title has to be to join a channel. `meaning` counts in standard deviations above how like the
 * seed the library is as a whole, so it holds for any model. `words` is a score of `likeness`, where half of
 * the genres in common, the same year and the same rating come to 0.4.
 */
export const FLOORS: Record<Reach, { meaning: number; words: number }> = {
  close: { meaning: 2, words: 0.5 }, normal: { meaning: 1.5, words: 0.4 }, wide: { meaning: 1, words: 0.3 },
};
export const newSeed = (): number => Math.floor(Math.random() * 2 ** 31);
/** A channel for what was searched, called like that. It starts from these titles and fills itself with others like them. */
export const channelFor = (text: string, items: string[]): ChannelDraft => ({ title: text.charAt(0).toUpperCase() + text.slice(1, 100), seed: newSeed(), items, alike: true });

/** The same for the same words, and otherwise as good as random. */
export function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Genres that set a title apart, under one name each. The rest, such as Drama or Family, say too little to keep a title off. */
const APART: Record<string, string> = {
  animation: 'animation', anime: 'animation', horror: 'horror', documentary: 'documentary', reality: 'reality', 'reality tv': 'reality', 'game show': 'game show',
  'talk show': 'talk show', talk: 'talk show', news: 'news', war: 'war', western: 'western', music: 'music', musical: 'music', sport: 'sport', sports: 'sport', childrens: 'children',
};
/**
 * The genres of a title that set it apart. Only those the server lists: one that JellyMind or the viewer added says
 * that a title has much of it, and a space film with gunslingers is still at home among space films. Animation is
 * the exception, since a tag that says so is about how the title was made.
 */
const apart = (c: Card) => new Set(c.genres.flatMap((g) => {
  const name = APART[g.toLowerCase().replace(/['’]/g, '').replace(/-/g, ' ')];
  return name && (name === 'animation' || !addedBy(c, g)) ? [name] : [];
}));
/**
 * What may join a channel that starts from these titles, however like them it is. A genre that sets a title
 * apart has to be on one of them, and is needed when all of them have it. Some genre has to be shared. The
 * audience is that of the seeds or the next one up or down. What is not known keeps nothing off.
 */
export function boundaryOf(seeds: readonly Card[]): (c: Card) => boolean {
  const kinds = seeds.map(apart);
  const some = new Set(kinds.flatMap((k) => [...k]));
  const every = [...some].filter((g) => kinds.every((k) => k.has(g)));
  const genres = new Set(seeds.flatMap((c) => c.genres));
  const bands = seeds.flatMap((c) => audienceOf(c.certificate) ?? []);
  const [youngest, oldest] = [Math.min(...bands) - 1, Math.max(...bands) + 1];
  return (c) => {
    const mine = apart(c);
    if ([...mine].some((g) => !some.has(g)) || every.some((g) => !mine.has(g))) return false;
    if (genres.size && c.genres.length && !c.genres.some((g) => genres.has(g))) return false;
    const band = audienceOf(c.certificate);
    return band === undefined || !bands.length || (band >= youngest && band <= oldest);
  };
}

/**
 * The movies and shows on a channel. Those that left the library are skipped, and come back if they do.
 * `alike` holds the titles like enough to each one the channel starts from, best first. Of those, only the
 * ones inside its boundary join. What the viewer took off is on no channel, not even as a choice of their own.
 */
export function channelTitles(titles: readonly Card[], c: ChannelTitles & Pick<ChannelSettings, 'unwatched' | 'without' | 'notGenres'>, alike: ReadonlyMap<string, readonly string[]> = new Map()): Card[] {
  const off = new Set(c.without);
  const not = new Set(c.notGenres?.map((g) => g.toLowerCase()));
  const wanted = (t: Card) => !t.hidden && !off.has(t.id) && !t.genres.some((g) => not.has(g.toLowerCase()));
  if (c.rules) return sortCards(filterCards(titles.filter(wanted), { ...c.rules, watched: c.unwatched ? false : undefined }), 'title');
  const byId = new Map(titles.map((t) => [t.id, t]));
  const on = new Set(c.items.filter((id) => byId.has(id)));
  if (c.alike) {
    // Each brings one in turn, so that none crowds out the others.
    const size = on.size + ALIKE;
    const inside = boundaryOf([...on].flatMap((id) => byId.get(id) ?? []));
    const may = (id: string) => {
      const card = byId.get(id);
      return card !== undefined && wanted(card) && inside(card);
    };
    let waiting = [...on].map((id) => (alike.get(id) ?? []).filter(may));
    while (waiting.length && on.size < size) {
      waiting = waiting.flatMap((list) => {
        const at = list.findIndex((id) => !on.has(id));
        if (at < 0) return [];
        if (on.size < size) on.add(list[at] as string);
        return [list.slice(at + 1)];
      });
    }
  }
  return [...on].flatMap((id) => (off.has(id) ? [] : (byId.get(id) ?? [])));
}

/** What a channel leaves out, as it is shown. Nothing for one that only plays chosen titles, where nothing joins. */
export const leavesOut = (c: Pick<ChannelDraft, 'notGenres' | 'items' | 'alike'>): string => (c.notGenres?.length && (!c.items || c.alike) ? `Not ${c.notGenres.join(' or ')}` : '');

/** Said of too many titles to mean anything. Shorter words are left out as they are. */
const COMMON = new Set('about after again against also another back because become becomes been before begins behind being between both came come comes could discover discovers down during each even every face faces find finds first five follow follows forced four from gets gives goes have help helps into just keep keeps know known last later life lives long look looks made make makes many more most much must named need never only other others over past place same season series should show some someone something soon start starts still story take takes than that their them then there these they thing things this those three through time together tries turn turns under until upon very want wants what when where which while will with without work works world would year years young your episode film movie'.split(' '));
const split = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const wordsOf = (c: Card) => new Set(split(`${c.title} ${c.overview}`).filter((w) => w.length > 3 && !COMMON.has(w)));

/**
 * Finds the movies and shows most like one, from what the cards say. For when there is no index to ask.
 * Half is how much of both titles' genres they share. The rest is words that both descriptions have,
 * where a rare word says more, then age and rating. Best first, down to a score of `atLeast`, of 1 at most.
 */
export function likeness(titles: readonly Card[]): (to: Card, atLeast: number) => Hit[] {
  const words = new Map(titles.map((c) => [c.id, wordsOf(c)]));
  const seen = new Map<string, number>();
  for (const all of words.values()) for (const w of all) seen.set(w, (seen.get(w) ?? 0) + 1);
  const weigh = (all: Iterable<string>) => {
    let sum = 0;
    for (const w of all) sum += Math.log(1 + titles.length / (seen.get(w) ?? 1)) ** 2;
    return sum;
  };
  const weights = new Map([...words].map(([id, all]) => [id, weigh(all)]));
  return (to, atLeast) => {
    const mine = words.get(to.id) ?? wordsOf(to);
    const weight = weights.get(to.id) ?? weigh(mine);
    return titles.flatMap((c) => {
      if (c.id === to.id) return [];
      const shared = c.genres.filter((g) => to.genres.includes(g)).length;
      const genres = shared && (2 * shared) / (c.genres.length + to.genres.length);
      const said = weigh([...(words.get(c.id) ?? [])].filter((w) => mine.has(w))) / (Math.sqrt(weight * (weights.get(c.id) ?? 0)) || 1);
      if (!genres && said < 0.1) return [];
      const age = c.year && to.year ? Math.max(0, 1 - Math.abs(c.year - to.year) / 20) : 0;
      const rating = c.rating && to.rating ? Math.max(0, 1 - Math.abs(c.rating - to.rating) / 5) : 0;
      return [{ id: c.id, score: 0.5 * genres + 0.35 * said + 0.1 * age + 0.05 * rating }];
    }).filter((x) => x.score >= atLeast).toSorted((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  };
}

/** When any of them was last watched. One that was only opened for a moment has a date too, and does not count. */
const latest = (cards: readonly Card[]) => cards.map((c) => (c.played || c.position ? (c.lastPlayed ?? '') : '')).toSorted().at(-1) ?? '';
/**
 * All episodes of a show once, from the one that is next: one that is half-watched, or else the one after
 * the last watched. Specials have no place on a channel. Neither have episodes without a season number, unless the
 * show has no numbered season: then they are the show, which would never get a turn. `all` are in order.
 */
export function episodesFrom(all: readonly Card[], unwatched = false): Card[] {
  const numbered = all.filter((e) => e.season);
  const episodes = numbered.length ? numbered : all.filter((e) => e.season === undefined);
  const watched = episodes.findLastIndex((e) => e.played);
  const recent = latest(episodes);
  const next = episodes.find((e) => e.position > 0 && !e.played && (e.lastPlayed ?? '') === recent)
    ?? episodes.slice(watched + 1).find((e) => !e.played) ?? episodes.find((e) => !e.played);
  // Seen to the end. Then the dates say how far the viewer is with watching it again.
  const again = recent ? episodes.findLastIndex((e) => e.lastPlayed === recent) : -1;
  const start = next ? episodes.indexOf(next) : episodes[again]?.position ? again : again + 1;
  const line = [...episodes.slice(start), ...episodes.slice(0, start)];
  return unwatched ? line.filter((e) => !e.played) : line;
}

/** How far the viewer is on a channel. Only watching the channel moves it. */
export interface Place {
  /** Each time round has its own order. */
  round: number;
  /** Titles that had their turn this time round. */
  done: string[];
  last?: string | undefined;
  /** The title being watched. It stays in front until it is over. */
  now?: string | undefined;
  /** The episode that is next, for shows whose turn has been shown. It stays, whatever is watched elsewhere. */
  episodes: Record<string, string>;
  /** When the channel was last watched. */
  at?: string | undefined;
}
export const START: Place = { round: 0, done: [], episodes: {} };
/** An episode or movie with its place on a channel. A title has one turn in a round. */
export type Entry = Card & { round: number };
export const titleOf = (c: Card): string => c.seriesId ?? c.id;

/** The titles still to come this time round. Each has a place of its own, so one that is added or deleted does not move the others. */
function roundOf(titles: readonly Card[], seed: number, { round, done, last, now }: Pick<Place, 'round' | 'done' | 'last' | 'now'>): Card[] {
  const past = new Set(done);
  const order = titles.filter((c) => c.id !== now && !past.has(c.id)).map((c) => ({ c, at: hashOf(`${seed}:${round}:${c.id}`) })).toSorted((a, b) => a.at - b.at || a.c.id.localeCompare(b.c.id)).map((x) => x.c);
  const first = titles.find((c) => c.id === now);
  if (first) return [first, ...order];
  // Not the same show twice in a row, while there is another.
  if (order[1] && order[0]?.id === last) order.unshift(...order.splice(1, 1));
  return order;
}

/** Entries with no known length count as this long. Seconds. */
const ASSUMED = { Movie: 100 * 60, Series: 45 * 60, Episode: 45 * 60 };
/** How long an entry takes. One that is half-watched goes on where it was. */
export const lengthOf = (c: Card): number => Math.max(60, (c.duration || ASSUMED[c.type]) - c.position);

export interface Lineup {
  entries: Entry[];
  /** Shows whose episodes are needed first. The entries are complete once there are none. */
  missing: string[];
  /** Shows that had a turn, with the episode they gave. */
  episodes: Record<string, string>;
}
/**
 * What a channel plays from its place on, one after another. Every title has a turn before any comes round
 * again, in another order. A show gives its next episode, and starts again after its last. It only ends when
 * nothing unwatched is left on a channel that asks for that.
 */
export function lineupOf(titles: readonly Card[], episodesOf: ReadonlyMap<string, readonly Card[]>, { seed, unwatched }: Pick<ChannelSettings, 'seed' | 'unwatched'>, place: Place, size: number): Lineup {
  const entries: Entry[] = [];
  const missing = new Set<string>();
  const episodes: Record<string, string> = {};
  const shows = new Map<string, { parts: Card[]; at: number }>();
  const partsOf = (show: string, all: readonly Card[]) => {
    const parts = episodesFrom(all, unwatched);
    const kept = unwatched && show !== place.now ? -1 : parts.findIndex((e) => e.id === place.episodes[show]);
    return kept > 0 ? [...parts.slice(kept), ...parts.slice(0, kept)] : parts;
  };
  let count = 0;
  const gone = new Set<string>();
  let at: Pick<Place, 'round' | 'done' | 'last' | 'now'> = place;
  for (;;) {
    const before = count;
    for (const c of roundOf(titles.filter((t) => !gone.has(t.id)), seed, at)) {
      let next: Card | undefined = c;
      if (c.type === 'Series') {
        const all = episodesOf.get(c.id);
        if (!all) {
          // Goes on, to find all that is needed at once.
          missing.add(c.id);
          at = { ...at, last: c.id };
          if (++count >= size) return { entries: [], missing: [...missing], episodes: {} };
          continue;
        }
        const show = shows.get(c.id) ?? { parts: partsOf(c.id, all), at: 0 };
        shows.set(c.id, show);
        next = unwatched ? show.parts[show.at] : show.parts[show.at % (show.parts.length || 1)];
        show.at++;
        if (next && !episodes[c.id]) episodes[c.id] = next.id;
      } else if (unwatched) {
        if (c.played) next = undefined;
        gone.add(c.id);
      }
      if (!next) {
        gone.add(c.id);
        continue;
      }
      // The second time round nobody is half-way any more.
      entries.push({ ...next, ...(entries.some((e) => e.id === next.id) ? { position: 0 } : {}), round: at.round });
      at = { ...at, last: c.id };
      if (++count >= size) return missing.size ? { entries: [], missing: [...missing], episodes: {} } : { entries, missing: [], episodes };
    }
    // What is left of this round may be nothing, but a whole one with nothing is the end.
    if (count === before && at !== place && !at.done.length) break;
    at = { round: at.round + 1, done: [], last: at.last };
  }
  return missing.size ? { entries: [], missing: [...missing], episodes: {} } : { entries, missing: [], episodes };
}

/** The viewer starts an entry. What stood before it is passed over, and is on again the next time round. */
export function startedAt(titles: readonly Card[], seed: number, place: Place, entry: Entry, at: string): Place {
  const title = titleOf(entry);
  let now: Place = place;
  while (now.round < entry.round) {
    const order = entry.round - now.round > LINEUP ? [] : roundOf(titles, seed, now);
    now = { ...now, round: order.length ? now.round + 1 : entry.round, done: [], last: order.at(-1)?.id ?? now.last, now: undefined };
  }
  const order = roundOf(titles, seed, now).map((c) => c.id);
  const passed = entry.round < now.round ? [] : order.slice(0, Math.max(0, order.indexOf(title)));
  return { round: now.round, done: [...now.done, ...passed], last: passed.at(-1) ?? now.last, now: title, episodes: entry.type === 'Episode' ? { [title]: entry.id } : {}, at };
}
/** The entry was watched to its end. */
export function finishedAt(place: Place, title: string, at: string): Place {
  if (place.now !== title) return place;
  const { [title]: _, ...episodes } = place.episodes;
  return { ...place, done: [...place.done, title], last: title, now: undefined, episodes, at };
}

/** When each entry would be on, in milliseconds, if the first went on now. One that is half-watched began earlier. */
export function scheduleOf<T extends Card>(entries: readonly T[], now: number): { entry: T; start: number; end: number }[] {
  let at = now;
  return entries.map((entry, i) => {
    const start = at - (i ? 0 : entry.position * 1000);
    at += lengthOf(entry) * 1000;
    return { entry, start, end: at };
  });
}

/** Words that say nothing about what is looked for. */
const LITTLE = new Set('a an the and or of in on at to for from with by my me us we i it is are that this some any all but channel channels show shows movie movies'.split(' '));
const meant = (text: string): string[] => {
  const words = split(text);
  const some = words.filter((w) => !LITTLE.has(w) && !COMMON.has(w));
  return some.length ? some : words;
};
/** "Comedies" and "comedy", "night" and "nights". */
const stem = (w: string) => (w.length > 4 ? w.replace(/(?:ies|es|s|y|e)$/, '') : w);
const alikeWords = (a: string, b: string) => stem(a) === stem(b) || (a.length > 2 && b.startsWith(a));

/** A title that fits what was typed. More is better, and only compared with others of the same search. */
export interface Hit { id: string; score: number }
/** Looks for the words themselves, for when there is no index to ask: titles with all of them, or else with any. */
export function hitsByWord(titles: readonly Card[], text: string): Hit[] {
  const words = meant(text);
  const all = search(titles, words.join(' '));
  if (all.length) return all.map((c) => ({ id: c.id, score: 1 }));
  const found = new Map<string, number>();
  for (const w of words) search(titles, stem(w)).forEach((c, i) => found.set(c.id, (found.get(c.id) ?? 0) + 1 - i / 100));
  return [...found].map(([id, score]) => ({ id, score })).toSorted((a, b) => b.score - a.score);
}

/** Without those far below the first: a name that was typed in full stands alone. */
export const closest = (hits: readonly Hit[]): Hit[] => hits.filter((h) => h.score >= (hits[0]?.score ?? 0) / 10);

/** The titles that fit best decide. This many, and in a small library no more than a quarter of it. */
const BEST = 12;
/** Fitting less than this is chance. */
const FITS = 0.08;
export interface Fit {
  id: string;
  score: number;
  /** The titles on the channel that fit best, three at most. */
  titles: string[];
  /** Genres of its rules that were asked for. */
  genres: string[];
}
/**
 * The channels that fit what was typed, best first. One counts by how many of the best titles are on it, the
 * first ones most, less what a channel of its size would have by chance: one with the whole library says nothing.
 * Its name counts too, and the genres of its rules. `library` is how many titles there are.
 */
export function fitting(channels: readonly { channel: Channel; on: readonly string[] }[], text: string, { hits, genres = [], library }: { hits: readonly Hit[]; genres?: readonly string[] | undefined; library: number }): Fit[] {
  const words = meant(text);
  const best = closest(hits).slice(0, Math.min(BEST, Math.ceil(library / 4)));
  const worth = best.map((_, i) => 1 / (1 + i / 4));
  const total = worth.reduce((a, b) => a + b, 0);
  return channels.flatMap(({ channel, on }) => {
    const there = new Set(on);
    const mine = best.filter((h) => there.has(h.id));
    // Something is always nearest. One title alone has to be one of the first two.
    const sound = mine.length > 1 || best.slice(0, 2).some((h) => there.has(h.id));
    const share = sound && total ? best.reduce((sum, h, i) => sum + (there.has(h.id) ? (worth[i] as number) : 0), 0) / total : 0;
    const chance = on.length / (library || 1);
    // Whether one certain title is on a channel is no matter of chance, but a smaller channel is more about it.
    const content = best.length === 1 ? share * (1 - chance / 2) : Math.max(0, share - chance);
    const name = split(channel.title);
    const said = words.filter((w) => name.some((n) => alikeWords(w, n))).length / (words.length || 1);
    const ruled = (channel.rules?.genres ?? []).filter((g) => genres.includes(g) || split(g).every((part) => words.some((w) => alikeWords(w, part))));
    const score = content + (said === 1 ? 1 : said / 2) + (ruled.length ? 0.5 : 0);
    return score >= FITS ? [{ id: channel.id, score, titles: (sound ? mine : []).slice(0, 3).map((h) => h.id), genres: ruled }] : [];
  }).toSorted((a, b) => b.score - a.score);
}

/** Why a channel was found: the titles on it that fit, or the genres it plays. */
export const whyFits = ({ titles, genres }: { titles: readonly string[]; genres: readonly string[] }): string =>
  titles.length ? `Has ${titles.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : genres.length ? `Plays ${genres.join(' and ')}` : 'Fits by its name';
/** Why nothing plays on a channel. `count` is of the movies and shows on it. */
export function nothingOn({ count, channel }: { count: number; channel: Channel }): string {
  if (count && channel.unwatched) return 'You have watched everything on this channel.';
  if (!count && channel.without?.length && !channel.unwatched) return 'Nothing is left on this channel. Titles you took off can be put back under Edit.';
  if (count) return 'There are no regular episodes to play on this channel yet.';
  if (!channel.rules) return 'The titles on this channel are not in your library any more.';
  return channel.unwatched ? 'No titles you have not watched match these rules.' : 'No titles match these rules.';
}

/** What comes after an entry of a lineup. The same title may come round again on a small channel. All of it once that entry is behind. */
export const entriesAfter = <T extends { id: string; round: number }>(lineup: readonly T[], { id, round }: { id: string; round: number }): T[] =>
  lineup.slice(lineup.findIndex((e) => e.id === id && e.round === round) + 1);

/** One title in the guide, in words. */
export interface GuideCell<T extends Card> {
  entry: T;
  /** From when to when. */
  when: string;
  name: string;
  /** Which episode, or what kind of movie. */
  more: string;
  /** How far the viewer is in it. Only for what is on, and only once it was begun. */
  part?: { seen: string; left: string };
}
/** A channel's row in the guide: what is on, and what follows. The times count from `now`, and are not kept to. */
export const guideCells = <T extends Card>(lineup: readonly T[], now: number): GuideCell<T>[] => scheduleOf(lineup, now).map(({ entry: e, start, end }, i) => ({
  entry: e, when: span(start, end), name: e.seriesTitle ?? e.title,
  more: e.type === 'Episode' ? facts(episodeCode(e), e.title) : facts(e.year, e.genres[0]),
  ...(i === 0 && e.position > 0 ? { part: { seen: runtime(e.position), left: runtime(left(e)) } } : {}),
}));
