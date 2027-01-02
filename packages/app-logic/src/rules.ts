/** Making and changing a channel: its rules in words, what they choose from, and how one choice changes the others. */
import { channelTitles, type ChannelDraft, type ChannelRules, type Reach } from './channels.ts';
import { facts } from './format.ts';
import { facetsOf, type Facet, type Facets } from './library.ts';
import type { Card } from './types.ts';

export type Kind = 'all' | 'Movie' | 'Series';
export const KINDS: [Kind, string][] = [['all', 'All'], ['Movie', 'Movies'], ['Series', 'Shows']];
export const REACH: [Reach, string][] = [['close', 'Close'], ['normal', 'Normal'], ['wide', 'Wide']];
export const REACH_MEANS = 'Wide lets in more. What is animated, scary or for another age stays off unless you start from it.';
/** As long as the name of a channel may be. */
export const LONGEST_NAME = 100;

const RUNTIME_LABELS: Record<number, string> = { 60: '1 hour or less', 90: '1 to 1½ hours', 120: '1½ to 2 hours', 150: '2 to 2½ hours', Infinity: 'Over 2½ hours' };
/** Ratings have one decimal, so "7.1 – 8" is everything above 7 and up to 8. */
export const ratingLabel = (r: number | null): string => (r === null ? 'Not rated' : r === 1 ? '0 – 1' : `${r - 1}.1 – ${r}`);
export const decadeLabel = (d: number | null): string => (d === null ? 'Not known' : `${d}s`);
export const runtimeLabel = (r: number | null): string => (r === null ? 'Not known' : (RUNTIME_LABELS[r] ?? ''));

export const toggled = <T>(list: readonly T[] | undefined, value: T): T[] => (list?.includes(value) ? list.filter((v) => v !== value) : [...(list ?? []), value]);

/** The rules in words. */
export function wordsFor({ type, genres = [], anyGenre, decades = [], ratings = [], runtimes = [] }: ChannelRules): string {
  return facts(
    type === 'Movie' ? 'Movies' : type === 'Series' ? 'Shows' : 'Movies and shows', genres.join(anyGenre ? ' or ' : ' and '), decades.map(decadeLabel).join(' or '),
    ratings.length > 0 && `Rating ${ratings.map(ratingLabel).join(' or ')}`, runtimes.map(runtimeLabel).join(' or '),
  );
}

/** The channel with some of its rules changed. A genre that is asked for is not left out as well. */
export function withRules(c: ChannelDraft, change: ChannelRules): ChannelDraft {
  const rules = { ...c.rules, ...change };
  return { ...c, rules, items: undefined, alike: undefined, ...(c.notGenres ? { notGenres: c.notGenres.filter((g) => !rules.genres?.includes(g)) } : {}) };
}
/** What the rules choose from, with how many titles each choice would show. Counted beside what the channel leaves out, so that the numbers add up. */
export const choicesFor = (titles: readonly Card[], { rules = {}, unwatched, without, notGenres }: ChannelDraft): Facets =>
  facetsOf(channelTitles(titles, { rules: { type: rules.type }, unwatched, without, notGenres }), rules);
/** Genres to keep off a channel, each with how many titles that could be on it have it. Not one that its rules ask for. */
export function leaveOutFor(titles: readonly Card[], { rules, unwatched, without, notGenres = [] }: ChannelDraft): Facet<string>[] {
  // What joins the titles of a channel that fills itself can be anything.
  const from = rules ? channelTitles(titles, { rules, unwatched, without }) : titles.filter((t) => !t.hidden);
  const counts = new Map(notGenres.map((g) => [g, 0]));
  for (const t of from) for (const g of t.genres) if (!rules?.genres?.includes(g)) counts.set(g, (counts.get(g) ?? 0) + 1);
  return [...counts].toSorted(([a], [b]) => a.localeCompare(b)).map(([value, count]) => ({ value, count }));
}
