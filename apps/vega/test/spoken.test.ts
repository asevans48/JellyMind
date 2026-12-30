/** What a screen reader is given to say. */
import type { Card } from '@jellymind/app-logic';
import { expect, it } from 'vitest';
import type { PlayerState } from '../src/logic/player.ts';
import { aloud, moment, sentences, spokenCard, standing, toSay } from '../src/logic/spoken.ts';

const card = (more: Partial<Card>): Card => ({ id: 'a', type: 'Movie', title: 'Cold Pier', genres: [], overview: '', favourite: false, played: false, position: 0, ...more });

it('puts signs and short forms in words', () => {
  expect(aloud('S1 E2 · 1h 05m · ★ 7.7 · 1 min')).toBe('season 1, episode 2, 1 hour 5 minutes, rated 7.7, 1 minute');
  expect(aloud('2h 00m · 9:00 PM – 11:00 PM')).toBe('2 hours, 9:00 PM to 11:00 PM');
  expect([0, 61, 3600, 3725].map(moment)).toEqual(['0 seconds', '1 minute 1 second', '1 hour', '1 hour 2 minutes 5 seconds']);
  expect(sentences('Divers find a door.', '', undefined, '7 min')).toBe('Divers find a door. 7 minutes');
});
it('says of a card what it shows', () => {
  expect(spokenCard(card({ year: 2015, duration: 420 }))).toBe('Cold Pier, movie, 2015, 7 minutes');
  expect(spokenCard(card({ duration: 420, position: 180 }))).toBe('Cold Pier, movie, 4 minutes left');
  expect(spokenCard(card({ duration: 420, played: true }))).toBe('Cold Pier, movie, 7 minutes, watched');
  expect(spokenCard(card({ type: 'Series', title: 'Hollow Pines', year: 2022, unwatched: 2 }))).toBe('Hollow Pines, show, 2022, 2 not watched');
  expect(spokenCard(card({ type: 'Episode', title: 'Arrival', seriesTitle: 'Hollow Pines', season: 1, episode: 1, duration: 420 }))).toBe('Hollow Pines, season 1, episode 1, Arrival, 7 minutes');
  expect(standing(card({ played: true, mine: 1, hidden: true }))).toBe('Watched · You gave it 1 star · Not suggested to you');
  expect(standing(card({}))).toBe('');
});

const playing: PlayerState = { phase: 'playing', title: 'Cold Pier', subtitle: '', duration: 400, at: 60, paused: false, waiting: false, controls: false, spot: 'bar', buttons: ['tracks', 'next'], problem: '', mayRetry: false, alike: false };
/** What is said of one change after another. */
const story = (...changes: Partial<PlayerState>[]) => {
  let was: PlayerState | undefined;
  return changes.map((c) => {
    const now: PlayerState = { ...(was ?? playing), ...c };
    const said = toSay(was, now);
    was = now;
    return said;
  });
};
it('tells what happens in the player, and is quiet while the film runs', () => {
  expect(story(
    { phase: 'opening', title: '', at: 0 }, { title: 'Cold Pier', channel: 'Sea' }, { phase: 'playing', at: 0.2 }, { at: 30 }, { at: 60, controls: true }, { controls: false },
    { paused: true, controls: true }, { paused: false }, { at: 90, waiting: true }, { waiting: false }, { spot: 'tracks' }, { spot: 'next' }, { controls: false, spot: 'bar' },
  )).toEqual([
    undefined, 'Opening Cold Pier. On Sea', 'Playing Cold Pier', undefined, 'Playing, 1 minute of 6 minutes 40 seconds. Select pauses', undefined,
    'Paused at 1 minute of 6 minutes 40 seconds', 'Playing', '1 minute 30 seconds', undefined, 'Sound and subtitles, button', 'Next on this channel, button', undefined,
  ]);
});
it('reads the tracks one by one', () => {
  const menu = { columns: [{ title: 'Sound', tracks: [{ index: 1, label: 'English', chosen: true }, { index: 2, label: 'Commentary', chosen: false }] }, { title: 'Subtitles', tracks: [{ index: null, label: 'Off', chosen: true }] }], column: 0, at: [0, 0] };
  expect(story({}, { menu }, { menu: { ...menu, at: [1, 0] } }, { menu: { ...menu, column: 1, at: [1, 0] } }, { menu: undefined }).slice(1)).toEqual([
    'Sound, English, chosen, 1 of 2', 'Commentary, 2 of 2', 'Subtitles, Off, chosen, 1 of 1', 'Closed',
  ]);
});
it('tells what comes next once, and not every second', () => {
  const next = card({ id: 'b', title: 'Low Tide', year: 2020 });
  expect(story({}, { phase: 'ended', next, spot: 'yes' }, { seconds: 10 }, { seconds: 9 }, { spot: 'no' }, { seconds: undefined }, { phase: 'opening' }, { title: 'Low Tide' }).slice(1)).toEqual([
    undefined, 'Finished: Cold Pier. Next: Low Tide, movie, 2020. Starts in 10 seconds. Play now, button', undefined, "Don't start, button", 'It does not start by itself. Back, button', undefined, 'Opening Low Tide',
  ]);
});
it('tells a problem and its two buttons', () => {
  expect(story({}, { phase: 'failed', problem: 'This video stopped unexpectedly', mayRetry: true, spot: 'yes' }, { spot: 'no' }).slice(1)).toEqual(['Cold Pier. This video stopped unexpectedly. Try again, button', 'Back, button']);
});
