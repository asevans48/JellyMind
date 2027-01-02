/** What the remote stands on, and where it goes when that is gone. */
import { expect, it } from 'vitest';
import { backTo, Standing } from '../src/logic/standing.ts';

const spot = (there = true) => ({ current: there ? {} : null });
it('knows when nothing has the focus', () => {
  const s = new Standing<string>();
  expect(s.holds()).toBe(false);
  const [a, b] = [spot(), spot()];
  s.on(a, 'guide');
  expect([s.holds(), s.holds('guide'), s.holds('channel')]).toEqual([true, true, false]);
  // The next says so first, and then the one before.
  s.on(b, 'guide');
  s.off(a);
  expect(s.holds('guide')).toBe(true);
  // It went away with its page, without a word.
  b.current = null;
  expect(s.holds('guide')).toBe(false);
});
it('counts nothing on a page that is covered', () => {
  const s = new Standing<string>();
  s.on(spot(), 'guide');
  s.leave('home');
  expect(s.holds()).toBe(true);
  s.leave('guide');
  expect(s.holds()).toBe(false);
});
it('leaves the menu and the keyboard alone', () => {
  const s = new Standing<string>();
  s.on(spot());
  expect(s.holds('guide')).toBe(true);
  s.on(spot(false), 'guide');
  s.typing = true;
  expect(s.holds('guide')).toBe(true);
});
it('goes back to what had it, or to what the page begins with, or to anything', () => {
  const [last, one, first] = [spot(), spot(), spot()];
  const all = [[one, false], [first, true]] as const;
  expect(backTo(last, all)).toBe(last);
  last.current = null;
  expect(backTo(last, all)).toBe(first);
  first.current = null;
  expect(backTo(undefined, all)).toBe(one);
  expect(backTo(undefined, [])).toBeUndefined();
});
