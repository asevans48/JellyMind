import { filterCards, sortCards, type Filters } from './library.ts';
import type { Card } from './types.ts';

/** What a rule channel plays. Without a type it is movies and shows. */
export type ChannelRules = Pick<Filters, 'type' | 'genres' | 'anyGenre' | 'decades' | 'ratings' | 'runtimes'>;
export interface ChannelSettings {
  title: string;
  /** Takes turns either way: in an order made from `seed`, or in the order chosen (by name, for rules). */
  order: 'shuffle' | 'order';
  seed: number;
  /** Only what has not been watched. Without it, a finished show starts again. */
  unwatched?: boolean | undefined;
}
/** Movies and shows the viewer chose, or rules that are looked at afresh each time. */
export type ChannelTitles = { items: string[]; rules?: undefined } | { rules: ChannelRules; items?: undefined };
export type ChannelDraft = ChannelSettings & ChannelTitles & { id?: string | undefined };
export type Channel = ChannelDraft & { id: string };

/** How many episodes and movies are lined up at a time. */
export const LINEUP = 40;
export const newSeed = (): number => Math.floor(Math.random() * 2 ** 31);

/** The same for the same words, and otherwise as good as random. */
export function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The movies and shows on a channel. Those that left the library are skipped, and come back if they do. */
export function channelTitles(titles: readonly Card[], c: ChannelTitles & Pick<ChannelSettings, 'unwatched'>): Card[] {
  if (c.items) {
    const byId = new Map(titles.map((t) => [t.id, t]));
    return [...new Set(c.items)].flatMap((id) => byId.get(id) ?? []);
  }
  return sortCards(filterCards(titles.filter((t) => !t.hidden), { ...c.rules, watched: c.unwatched ? false : undefined }), 'title');
}

/** Swaps movies among their own places, so that watched ones come after the others. */
function unwatchedFirst<T extends { card: Card }>(all: readonly T[]): T[] {
  const movies = all.filter((t) => t.card.type === 'Movie').toSorted((a, b) => Number(a.card.played) - Number(b.card.played));
  return all.map((t) => (t.card.type === 'Movie' ? (movies.shift() as T) : t));
}
/**
 * The order in which titles get a turn. Each has a place of its own for a seed, so one that is
 * added or deleted does not move the others.
 */
export function drawOf(titles: readonly Card[], { order, seed, unwatched }: Pick<ChannelSettings, 'order' | 'seed' | 'unwatched'>): Card[] {
  const open = titles.filter((c) => !unwatched || !c.played);
  const drawn = order === 'order' ? open : open.toSorted((a, b) => hashOf(`${seed}:${a.id}`) - hashOf(`${seed}:${b.id}`));
  return unwatchedFirst(drawn.map((card) => ({ card }))).map((t) => t.card);
}

/** When any of them was last watched. One that was only opened for a moment has a date too, and does not count. */
const latest = (cards: readonly Card[]) => cards.map((c) => (c.played || c.position ? (c.lastPlayed ?? '') : '')).toSorted().at(-1) ?? '';
/**
 * All episodes of a show once, from the one that is next: one that is half-watched, or else the one after
 * the last watched. `episodes` are in order, with specials last.
 */
export function episodesFrom(episodes: readonly Card[], unwatched = false): Card[] {
  const regular = episodes.filter((e) => e.season);
  const watched = regular.findLastIndex((e) => e.played);
  const recent = latest(episodes);
  const next = episodes.find((e) => e.position > 0 && !e.played && (e.lastPlayed ?? '') === recent)
    ?? regular.slice(watched + 1).find((e) => !e.played) ?? regular.find((e) => !e.played) ?? episodes.find((e) => !e.played);
  // Seen to the end. Then the dates say how far the viewer is with watching it again.
  const again = recent ? episodes.findLastIndex((e) => e.lastPlayed === recent) : -1;
  const start = next ? episodes.indexOf(next) : episodes[again]?.position ? again : again + 1;
  const all = [...episodes.slice(start), ...episodes.slice(0, start)];
  return unwatched ? all.filter((e) => !e.played) : all;
}

/** A title that takes turns. A movie has no episodes. */
export interface Turn { card: Card; episodes: readonly Card[] }

/** Goes on where the viewer left the channel: with what is half-watched, or after the show watched last. */
function goOn(turns: readonly Turn[]): Turn[] {
  let from = 0;
  let last = '';
  turns.forEach(({ card, episodes }, i) => {
    const show = card.type === 'Series';
    const at = show ? latest(episodes) : card.position && !card.played ? (card.lastPlayed ?? '') : '';
    if (at <= last) return;
    last = at;
    from = !show || episodes.some((e) => e.position > 0 && e.lastPlayed === at) ? i : i + 1;
  });
  return [...turns.slice(from), ...turns.slice(0, from)];
}

/**
 * What a channel plays, one after another. Each show gives its next episode when it is its turn, and
 * each movie plays once. The same titles, watched state and seed always give the same lineup.
 */
export function lineupOf(titles: readonly Turn[], { order, seed, unwatched }: Pick<ChannelSettings, 'order' | 'seed' | 'unwatched'>, length = LINEUP): Card[] {
  const turns = unwatchedFirst(goOn(titles));
  const movies = turns.filter((t) => t.card.type === 'Movie' && !(unwatched && t.card.played));
  const shows = turns.filter((t) => t.card.type === 'Series').map((t) => ({ ...t, parts: episodesFrom(t.episodes, unwatched), at: 0 })).filter((s) => s.parts.length);
  const left = () => shows.filter((s) => !unwatched || s.at < s.parts.length);
  // Shuffled movies are spread over the rounds. Otherwise a few shows would wait behind all of them.
  const longest = Math.max(1, ...shows.map((s) => s.parts.length));
  const needed = shows.length && order === 'shuffle' ? Math.max(1, Math.ceil((length - movies.length) / shows.length)) : 1;
  const rounds = unwatched ? Math.min(needed, longest) : needed;
  const out: Card[] = [];
  let before = '';
  for (let round = 0; out.length < length; round++) {
    const some = movies.splice(0, Math.ceil(movies.length / Math.max(1, rounds - round)));
    const now = new Set([...left(), ...some].map((t) => t.card.id));
    const turn = turns.filter((t) => now.has(t.card.id));
    if (round && order === 'shuffle') turn.sort((a, b) => hashOf(`${seed}:${round}:${a.card.id}`) - hashOf(`${seed}:${round}:${b.card.id}`));
    // Not the same show twice in a row, while there is another.
    if (turn[1] && turn[0]?.card.id === before) turn.splice(0, 2, turn[1], turn[0]);
    const size = out.length;
    for (const { card } of turn) {
      const show = shows.find((s) => s.card.id === card.id);
      const next = show ? show.parts[show.at++ % show.parts.length] : card;
      // The only episode of the only show would follow itself for ever.
      if (!next || next.id === out.at(-1)?.id) continue;
      out.push(next);
      before = card.id;
    }
    if (out.length === size) break;
  }
  return out.slice(0, length);
}
