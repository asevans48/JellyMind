/** What the page that makes a channel offers, and what comes of each choice. */
import { channelTitles, type Card, type ChannelDraft } from '@jellymind/app-logic';
import { expect, it } from 'vitest';
import { linesOf, mayBeSaved, nameOf, type LineId } from '../src/logic/editor.ts';

const card = (id: string, genres: string[], over: Partial<Card> = {}): Card => ({ id, type: 'Movie', title: id.toUpperCase(), genres, overview: '', favourite: false, played: false, position: 0, year: 1994, rating: 7.5, duration: 5000, ...over });
const TITLES = [card('a', ['Comedy', 'Horror']), card('b', ['Comedy'], { type: 'Series', year: 2003 }), card('c', ['War'], { played: true })];
const rules = (over: Partial<ChannelDraft> = {}) => ({ title: '', seed: 1, rules: { anyGenre: true }, ...over }) as ChannelDraft;
const filled = (over: Partial<ChannelDraft> = {}) => ({ title: 'Like A', seed: 1, items: ['a'], alike: true, ...over }) as ChannelDraft;
const line = (c: ChannelDraft, id: LineId, taken?: string[]) => linesOf(c, TITLES, taken).find((l) => l.id === id);
/** The channel after that choice. */
const choose = (c: ChannelDraft, id: LineId, label: string) => {
  const next = line(c, id)?.choices?.find((o) => o.label === label)?.next;
  if (!next) throw new Error(`No ${label} at ${id}`);
  return next;
};
const on = (c: ChannelDraft) => channelTitles(TITLES, c).map((t) => t.id);

it('makes a channel from rules, one choice after another', () => {
  let c = rules();
  expect(linesOf(c, TITLES).map((l) => l.id)).toEqual(['name', 'type', 'genres', 'leave', 'decades', 'unwatched']);
  expect(on(c)).toEqual(['a', 'b', 'c']);
  c = choose(choose(c, 'genres', 'Comedy'), 'genres', 'War');
  expect(line(c, 'genres')?.value).toBe('Comedy or War');
  expect(on(c)).toEqual(['a', 'b', 'c']);
  expect(on(choose(c, 'genres', 'All of these'))).toEqual([]);
  expect(line(choose(c, 'decades', '2000s'), 'decades')?.value).toBe('2000s');
  c = choose(c, 'leave', 'Not Horror');
  expect([line(c, 'leave')?.value, on(c)]).toEqual(['Not Horror', ['b', 'c']]);
  c = line(c, 'unwatched')?.next ?? c;
  expect([line(c, 'unwatched')?.value, on(c)]).toEqual(['On', ['b']]);
  expect(on(choose(c, 'type', 'Movies'))).toEqual([]);
  // With one year left, there is nothing to choose there.
  expect(line(c, 'decades')).toBeUndefined();
});
it('names a channel after its rules until it has a name', () => {
  const c = choose(rules(), 'genres', 'Comedy');
  expect(nameOf(c)).toBe('Movies and shows · Comedy');
  expect(line(c, 'name')?.means).toContain('“Movies and shows · Comedy”');
  expect(nameOf({ ...c, title: '  Laughs ' })).toBe('Laughs');
  expect(nameOf({ ...c, title: 'x'.repeat(200) })).toHaveLength(100);
});
it('offers for a channel that fills itself what the desktop does', () => {
  expect(linesOf(filled(), TITLES).map((l) => l.id)).toEqual(['name', 'alike', 'reach', 'leave', 'unwatched']);
  expect(choose(filled(), 'reach', 'Wide')).toMatchObject({ reach: 'wide', items: ['a'], alike: true });
  expect(choose(filled(), 'leave', 'Not War')).toMatchObject({ notGenres: ['War'] });
  // Nothing joins one that only plays chosen titles.
  const chosen = line(filled(), 'alike')?.next ?? filled();
  expect(linesOf(chosen, TITLES).map((l) => l.id)).toEqual(['name', 'alike', 'unwatched']);
  expect(mayBeSaved(chosen, TITLES)).toBe(true);
  expect(mayBeSaved(filled({ items: ['gone'] }), TITLES)).toBe(false);
  expect(mayBeSaved(filled({ title: ' ' }), TITLES)).toBe(false);
});
it('puts back what was taken off, and keeps it in sight', () => {
  const c = filled({ without: ['b', 'gone'] });
  expect(line(c, 'off', ['b', 'gone'])).toMatchObject({ value: 'B', choices: [{ label: 'B', on: true }] });
  const back = line(c, 'off', ['b', 'gone'])?.choices?.[0]?.next ?? c;
  expect(back.without).toEqual(['gone']);
  expect(line(back, 'off', ['b', 'gone'])).toMatchObject({ value: 'None', choices: [{ label: 'B', on: false }] });
});
