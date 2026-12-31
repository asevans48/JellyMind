import { expect, it } from 'vitest';
import { newsOf, type ListChange, type Task, type TaskState } from '../src/index.ts';

const T = (id: string) => ({ id, title: id });
const change = (over: Partial<ListChange>): ListChange => ({ id: 'l', kind: 'playlist', title: 'Evenings', local: true, added: [], removed: [], total: 0, ...over });
const done = (over: Partial<ListChange>) => change({ done: true, ...over });
const task = (state: TaskState, over: Partial<Task> = {}): Task => ({ id: 'a', text: 'tidy up', state, at: 0, log: [{ who: 'you', text: 'tidy up' }], changes: [], steps: [], made: [], ...over });
const was = (state: TaskState) => new Map([['a', state]]);
const AWAY = false;
const HERE = true;

it('says what came of a task', () => {
  expect(newsOf(was('working'), [task('done', { changes: [done({ created: true, added: ['x', 'y'].map(T) })] })], AWAY)).toBe('Done: tidy up. New playlist “Evenings” with 2 titles');
  expect(newsOf(was('working'), [task('done', { changes: [done({ added: [T('x')] }), change({ title: 'Turned down' })] })], AWAY)).toBe('Done: tidy up. “Evenings”: 1 added');
  expect(newsOf(was('working'), [task('done', { changes: ['a', 'b', 'c'].map((title) => done({ title, deleted: true })) })], AWAY)).toBe('Done: tidy up. 3 lists changed');
  expect(newsOf(was('working'), [task('failed', { log: [{ who: 'you', text: 'tidy up' }, { who: 'problem', text: 'There is no such list' }] })], AWAY)).toBe('Could not be done: tidy up. There is no such list');
  const edits = [{ id: 'c', title: 'Laughs', shared: false, off: [T('x'), T('y')], done: true as const }, { id: 'd', title: 'Boats', shared: false, back: [T('z')], done: true as const }];
  expect(newsOf(was('working'), [task('done', { edits })], AWAY)).toBe('Done: tidy up. “x” and “y” will not be on “Laughs”. “z” can be on “Boats” again');
  // Both, when it did something to both, and only how many when that is more than two things.
  const [list, [laughs, boats]] = [done({ added: [T('x')] }), edits];
  const both = (changes: ListChange[], e: Task['edits']) => newsOf(was('working'), [task('done', { changes, edits: e ?? [] })], AWAY);
  expect(both([list], [laughs!])).toBe('Done: tidy up. “Evenings”: 1 added. “x” and “y” will not be on “Laughs”');
  expect(both([list], [{ id: 'c', title: 'Laughs', shared: false, deleted: true, done: true }])).toBe('Done: tidy up. “Evenings”: 1 added. The channel “Laughs” was deleted');
  expect(both([list], edits)).toBe('Done: tidy up. 1 list and 2 channels changed');
  expect(both([list, list, list], [laughs!])).toBe('Done: tidy up. 3 lists and 1 channel changed');
  // What was not done is not news.
  expect(both([list], [{ ...boats!, done: undefined } as never])).toBe('Done: tidy up. “Evenings”: 1 added');
  // What was asked is not said twice.
  expect(newsOf(was('working'), [task('failed')], AWAY)).toBe('Could not be done: tidy up');
});
it('says it once, and never how it was saved', () => {
  for (const here of [HERE, AWAY]) {
    expect(newsOf(was('done'), [task('done')], here)).toBe('');
    expect(newsOf(was('waiting'), [task('applying')], here)).toBe('');
  }
});
it('is short away from the console, and tells every step in it', () => {
  for (const state of ['working', 'stopped', 'discarded'] as const) {
    expect(newsOf(new Map(), [task(state)], AWAY)).toBe('');
    expect(newsOf(new Map(), [task(state)], HERE)).toMatch(/: tidy up$/);
  }
  expect(newsOf(was('working'), [task('waiting')], AWAY)).toBe('Waiting for you: tidy up');
  // An agent works by itself. Only what it needs, or could not do, is worth an interruption.
  expect(newsOf(was('working'), [task('done', { agent: 'x' })], AWAY)).toBe('');
  expect(newsOf(was('working'), [task('failed', { agent: 'x' })], AWAY)).toBe('Could not be done: tidy up');
  expect(newsOf(was('working'), [task('waiting', { agent: 'x' })], AWAY)).toBe('Waiting for you: tidy up');
});
