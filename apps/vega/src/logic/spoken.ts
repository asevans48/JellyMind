import { episodeCode, facts, left, runtime, type Card } from '@jellymind/app-logic';
import type { PlayerState } from './player.ts';

/** What a screen reader says. It reads "S1 E2 · 4 min" letter by letter, so what stands on the screen is put in words. */
export const aloud = (text: string): string => text
  .replace(/\bS(\d+) E(\d+)\b/g, 'season $1, episode $2').replace(/★ ?/g, 'rated ')
  .replace(/\b(\d+)h (\d+)m\b/g, (_, h: string, m: string) => [many(Number(h), 'hour'), ...(Number(m) ? [many(Number(m), 'minute')] : [])].join(' '))
  .replace(/\b(\d+) min\b/g, (_, m: string) => many(Number(m), 'minute')).replaceAll(' · ', ', ').replaceAll(' – ', ' to ');
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** Parts with a pause between them. What is empty is left out. */
export const sentences = (...parts: (string | undefined | false)[]): string => parts.flatMap((p) => (p ? [aloud(p).replace(/[.\s]+$/, '')] : [])).join('. ');

/** A place in a film, as one would say it. */
export function moment(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const [h, m, rest] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return [h && many(h, 'hour'), m && many(m, 'minute'), (rest || s === 0) && many(rest, 'second')].filter(Boolean).join(' ');
}

/** What a card shows: its name, which episode or year, how far the viewer is. */
export function spokenCard(card: Card): string {
  const time = card.position ? `${runtime(left(card))} left` : runtime(card.duration);
  const rest = card.type === 'Episode' ? facts(episodeCode(card), card.seriesTitle && card.title, time)
    : card.type === 'Series' ? facts('show', card.year, !card.played && !!card.unwatched && `${card.unwatched} not watched`) : facts('movie', card.year, time);
  return aloud(facts(card.seriesTitle ?? card.title, rest, card.played && 'watched'));
}
/** Where something stands among others. Last, as most have heard enough by then. */
export const placeIn = (at: number, count: number, of?: string): string => `${at + 1} of ${count}${of ? ` in ${of}` : ''}`;

/** The same after what it is of. */
export const withPlace = (what: string, where: string | undefined): string => (where ? `${what}. ${where}` : what);

/** How a title stands with the viewer, as its page shows it. */
export const standing = (c: Card): string => facts(c.played && 'Watched', c.mine && `You gave it ${many(c.mine, 'star')}`, c.hidden && 'Not suggested to you');

export const nextLabel = (s: Pick<PlayerState, 'channel'>) => (s.channel ? 'Next on this channel' : 'Next episode');
/** The button or bar that the viewer stands on. Nothing in the player has the television's own focus. */
function spotOf(s: PlayerState): string {
  switch (s.spot) {
    case 'bar': return `${s.paused ? 'Paused' : 'Playing'}, ${moment(s.at)} of ${moment(s.duration)}. Select ${s.paused ? 'goes on' : 'pauses'}`;
    case 'skip': return `${s.offer === 'intro' ? 'Skip intro' : nextLabel(s)}, button`;
    case 'tracks': return 'Sound and subtitles, button';
    case 'next': return `${nextLabel(s)}, button`;
    case 'yes': return `${s.phase === 'failed' ? 'Try again' : 'Play now'}, button`;
    case 'no': return `${s.phase === 'failed' || s.seconds === undefined ? 'Back' : "Don't start"}, button`;
  }
}
function optionOf({ columns, column, at }: NonNullable<PlayerState['menu']>, named: boolean): string {
  const tracks = columns[column]?.tracks ?? [];
  const track = tracks[at[column] ?? 0];
  return [named && columns[column]?.title, track?.label, track?.chosen && 'chosen', placeIn(at[column] ?? 0, tracks.length)].filter(Boolean).join(', ');
}
/**
 * What there is to say about the player after something changed, or undefined. Time passes without a word, as someone is
 * listening to the film: its place is told when the viewer asks for it, by a key.
 */
export function toSay(was: PlayerState | undefined, s: PlayerState): string | undefined {
  const name = facts(s.title, s.subtitle);
  const on = s.channel && `On ${s.channel}`;
  if (s.phase === 'closed') return undefined;
  if (s.phase === 'failed') {
    if (was?.phase !== 'failed') return sentences(name, s.problem, spotOf(s));
    return was.spot === s.spot ? undefined : spotOf(s);
  }
  if (s.phase === 'ended') {
    const { next } = s;
    // Its countdown begins a moment after the end. Until then there is nothing to choose.
    if (!next || (s.seconds === undefined && was?.seconds === undefined)) return undefined;
    if (was?.phase !== 'ended' || was.next?.id !== next.id || was.seconds === undefined) {
      return sentences(`Finished: ${name}`, `${s.channel ? `Next on ${s.channel}` : s.alike ? 'You may like' : 'Next'}: ${spokenCard(next)}`, s.seconds !== undefined && `Starts in ${many(s.seconds, 'second')}`, spotOf(s));
    }
    if (was.seconds !== undefined && s.seconds === undefined) return sentences('It does not start by itself', spotOf(s));
    return was.spot === s.spot ? undefined : spotOf(s);
  }
  // The name of the last one stays until the next is known.
  if (s.phase === 'opening') return s.title && (was?.title !== s.title || was.subtitle !== s.subtitle) ? sentences(`Opening ${name}`, on) : undefined;
  if (s.menu) {
    const { menu } = was ?? {};
    if (menu && menu.column === s.menu.column && menu.at[menu.column] === s.menu.at[menu.column]) return undefined;
    return optionOf(s.menu, menu?.column !== s.menu.column);
  }
  if (was?.phase !== 'playing') return sentences(`Playing ${name}`, s.at >= 1 && `From ${moment(s.at)}`, s.spot !== 'bar' && spotOf(s));
  if (was.paused !== s.paused) return s.paused ? `Paused at ${moment(s.at)} of ${moment(s.duration)}` : 'Playing';
  if (was.menu) return 'Closed';
  // The film is on its way to another place, or waits for the network.
  if (s.waiting && !was.waiting) return moment(s.at);
  if (was.spot !== s.spot || was.offer !== s.offer) return s.spot === 'bar' && !s.controls ? undefined : spotOf(s);
  return s.controls && !was.controls ? spotOf(s) : undefined;
}
