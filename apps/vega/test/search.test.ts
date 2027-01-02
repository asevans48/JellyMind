/** The page that searches, against a server that answers when the test says so. */
import type { Card } from '@jellymind/app-logic';
import { EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import type { Answer, IndexState } from '@jellymind/viewer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Search, type Seeker } from '../src/logic/search.ts';

const card = (id: string): Card => ({ id, type: 'Movie', title: id, genres: [], overview: '', favourite: false, played: false, position: 0 });
const answer = (more: Partial<Answer> = {}): Answer => ({ titles: [{ card: card('found') }], episodes: [], meaning: true, sure: true, plan: EMPTY_PLAN, ...more });

let able: IndexState | Error;
let asked: { text: string; signal: AbortSignal; plan?: QueryPlan | undefined; before?: QueryPlan | undefined; ok(a: Answer): void; no(e: Error): void }[];
let thought: typeof asked;
let search: Search;
beforeEach(() => {
  vi.useFakeTimers();
  able = { items: 10, usable: true, llm: true };
  [asked, thought] = [[], []];
  const later = <T>(list: typeof asked) => (text: string, signal: AbortSignal, how: { plan?: QueryPlan | undefined; before?: QueryPlan | undefined } = {}) => new Promise<T>((ok, no) => list.push({ text, signal, ...how, ok: ok as never, no }));
  const seeker: Seeker = {
    here: (text) => (text.includes('nothing') ? [] : [{ card: card(`here ${text}`) }]),
    able: async () => {
      if (able instanceof Error) throw able;
      return able;
    },
    ask: later(asked), think: (text, signal, before) => later<Answer | undefined>(thought)(text, signal, { before }),
  };
  search = new Search(seeker);
});
afterEach(() => {
  search.close();
  vi.useRealTimers();
});
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ids = () => search.state().titles.map((m) => m.card.id);

it('shows what is known here at once, asks after a pause, and says how it searched', async () => {
  search.look('tide');
  expect(search.state()).toMatchObject({ phase: 'quick', how: 'Searching…' });
  expect(ids()).toEqual(['here tide']);
  await wait(300);
  expect(asked).toEqual([]);
  await wait(200);
  asked[0]?.ok(answer({ titles: [{ card: card('found'), why: 'With Ada Marsh' }] }));
  await wait(0);
  expect(search.state()).toMatchObject({ phase: 'done', how: 'Searched by name and by meaning', titles: [{ why: 'With Ada Marsh' }] });
});
it('gives up the search that is running when something else is typed', async () => {
  search.look('tide', true);
  await wait(0);
  search.look('tide table');
  expect(asked[0]?.signal.aborted).toBe(true);
  await wait(500);
  asked[1]?.ok(answer({ titles: [{ card: card('second') }] }));
  await wait(0);
  asked[0]?.ok(answer({ titles: [{ card: card('first') }] }));
  asked[0]?.no(new Error('late'));
  await wait(0);
  expect(ids()).toEqual(['second']);
  // The same once more is no new search.
  search.look('tide table ', true);
  await wait(1000);
  expect(asked).toHaveLength(2);
  search.look('');
  expect(search.state()).toMatchObject({ phase: 'idle', titles: [] });
});
it('has the language model read what is left, and gives that up too', async () => {
  search.look('friends on a trip', true);
  await wait(0);
  asked[0]?.ok(answer({ sure: false }));
  await wait(0);
  expect(search.state()).toMatchObject({ thinking: true, phase: 'done' });
  thought[0]?.ok(answer({ titles: [{ card: card('better') }] }));
  await wait(0);
  expect(search.state()).toMatchObject({ thinking: false });
  expect(ids()).toEqual(['better']);
  search.look('friends on a train', true);
  await wait(0);
  asked[1]?.ok(answer({ sure: false }));
  await wait(0);
  search.look('tide');
  expect(thought[1]?.signal.aborted).toBe(true);
  expect(search.state().thinking).toBe(false);
  thought[1]?.no(new Error('late'));
  await wait(100);
  expect(ids()).toEqual(['here tide']);
});
it.each([
  ['cannot be reached', Object.assign(new Error('fetch failed'), { name: 'TypeError' }), 'Your JellyMind server could not be reached'],
  ['is still starting', new Error('The index is still opening'), 'The index is still opening'],
  ['has read nothing yet', { items: 0, usable: false, llm: true }, 'Your JellyMind server has not read your library yet'],
])('looks here when the server %s, and says so', async (_, state, why) => {
  able = state;
  search.look('tide', true);
  await wait(0);
  expect(search.state()).toMatchObject({ phase: 'done', how: `${why}, so only titles, genres and descriptions were searched` });
  expect(ids()).toEqual(['here tide']);
  expect(asked).toEqual([]);
  search.look('nothing like it', true);
  await wait(0);
  expect(search.state()).toMatchObject({ phase: 'done', titles: [] });
});
it('looks here too when the answer does not come', async () => {
  search.look('tide', true);
  await wait(0);
  asked[0]?.no(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  await wait(0);
  expect(ids()).toEqual(['here tide']);
  expect(search.state().how).toContain('could not be reached');
});
it('says what the server cannot do', async () => {
  able = { items: 10, usable: false, llm: false };
  search.look('tide', true);
  await wait(0);
  asked[0]?.ok(answer({ meaning: false }));
  await wait(0);
  expect(search.state().how).toBe('Searched by name and by word, as your server has no search by meaning yet. Without a language model, long requests are read word by word');
});
it('offers what a command names, and knows a command for the player', async () => {
  search.look('play tide', true);
  await wait(0);
  asked[0]?.ok(answer({ start: { card: card('tide'), certain: true } }));
  await wait(0);
  expect(search.state()).toMatchObject({ start: { card: { id: 'tide' } }, command: false });
  search.look('pause', true);
  await wait(0);
  asked[1]?.ok(answer({ titles: [], plan: { ...EMPTY_PLAN, intent: 'control' } }));
  await wait(0);
  expect(search.state()).toMatchObject({ command: true });
  expect(search.state().start).toBeUndefined();
});
it('looks again without a part of what it understood, and with all of it when the text is sent once more', async () => {
  const plan: QueryPlan = { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Thriller'], unwatchedOnly: true } };
  search.look('unwatched thrillers', true);
  await wait(0);
  asked[0]?.ok(answer({ plan }));
  await wait(0);
  const { chips } = search.state();
  expect(chips.map((c) => c.label)).toEqual(['Thriller', 'Unwatched']);
  search.without(chips[1]?.without as QueryPlan);
  expect(ids()).toEqual(['found']);
  await wait(0);
  expect(asked[1]).toMatchObject({ text: 'unwatched thrillers', plan: { filters: { genres: ['Thriller'], unwatchedOnly: false } } });
  asked[1]?.ok(answer({ titles: [{ card: card('more') }], plan: chips[1]?.without as QueryPlan }));
  await wait(0);
  expect(ids()).toEqual(['more']);
  expect(search.state().chips.map((c) => c.label)).toEqual(['Thriller']);
  // Typing something else gives up a search without a chip too.
  search.without(chips[0]?.without as QueryPlan);
  await wait(0);
  search.look('unwatched thrillers', true);
  expect(asked[2]?.signal.aborted).toBe(true);
  await wait(0);
  expect(asked[3]?.plan).toBeUndefined();
});
it('shows what is left out, each to be taken away, and says what could not be', async () => {
  const plan: QueryPlan = { ...EMPTY_PLAN, avoid: ['dark'], filters: { ...EMPTY_PLAN.filters, notGenres: ['Horror'], notPeople: ['Ada Marsh'] } };
  search.look('no horror, not too dark, without ada marsh', true);
  await wait(0);
  asked[0]?.ok(answer({ plan }));
  await wait(0);
  const { chips, how } = search.state();
  expect(chips.map((c) => c.label)).toEqual(['Not Horror', 'Not with Ada Marsh', 'Less dark']);
  expect(how).not.toContain('Could not');
  search.without(chips[0]?.without as QueryPlan);
  await wait(0);
  expect(asked[1]).toMatchObject({ plan: { avoid: ['dark'], filters: { notGenres: [], notPeople: ['Ada Marsh'] } } });
  // A server that cannot tell what is dark: the plan comes back without it, so there is no such chip.
  asked[1]?.ok(answer({ plan: { ...plan, avoid: [], filters: { ...plan.filters, notGenres: [] } }, unmet: ['dark'], meaning: false }));
  await wait(0);
  expect(search.state().chips.map((c) => c.label)).toEqual(['Not with Ada Marsh']);
  expect(search.state().how).toMatch(/^Could not leave out dark\. These fit everything/);
});
it('adds more words to what was asked, with the language model too', async () => {
  const plan: QueryPlan = { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Thriller'] } };
  // There is nothing to add to yet.
  search.narrow('unwatched');
  search.look('thrillers', true);
  expect(search.narrows).toBe(false);
  await wait(0);
  asked[0]?.ok(answer({ plan }));
  await wait(0);
  expect(search.narrows).toBe(true);
  search.narrow(' the quiet ones ');
  expect(search.state()).toMatchObject({ text: 'thrillers', phase: 'done', how: 'Searching…' });
  await wait(0);
  expect(asked[1]).toMatchObject({ text: 'the quiet ones', before: plan });
  const narrower = { ...plan, semanticQuery: 'quiet' };
  asked[1]?.ok(answer({ plan: narrower, sure: false, titles: [{ card: card('one') }] }));
  await wait(0);
  expect(thought[0]).toMatchObject({ text: 'the quiet ones', before: plan });
  thought[0]?.ok(undefined as never);
  await wait(0);
  expect(ids()).toEqual(['one']);
  // And more on top of that.
  search.narrow('short');
  await wait(0);
  expect(asked[2]).toMatchObject({ before: narrower });
  asked[2]?.no(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  await wait(0);
  expect(ids()).toEqual(['one']);
  expect(search.state().how).toBe('Your JellyMind server could not be reached, so this is not narrowed down');
  // The same text once more is the whole search again.
  search.look('thrillers', true);
  await wait(0);
  expect(asked[3]?.before).toBeUndefined();
});
