import { expect, it } from 'vitest';
import { avoidedText, closest, spared, steered, unwanted } from '../src/steer.ts';

const list = (...ids: string[]) => ids.map((id) => ({ id }));
const z = (of: Record<string, number>) => new Map(Object.entries(of));

it('drops what is closer to the unwanted than to the wanted, and ranks the rest by both', () => {
  const wanted = z({ cosy: 2, noir: 2.5, grim: 1, far: -1 });
  const avoided = z({ cosy: -1, noir: 1.8, grim: 1.5, far: 0.5 });
  // "far" is closer to it too, and close to neither.
  expect(steered(['noir', 'cosy', 'grim', 'far', 'new'], avoided, wanted)).toEqual(['cosy', 'noir', 'new', 'far']);
  expect(unwanted('new', avoided, wanted)).toBe(false);
});
it('counts a title by the worst of several', () => expect(closest([z({ a: 1, b: 2 }), z({ a: 3 })])).toEqual(z({ a: 3, b: 2 })));
it('keeps the order of a list, without what is plainly unwanted', () => {
  expect(spared(list('b', 'bad', 'a', 'new'), z({ a: 0, b: 1.2, bad: 1.3 })).map((x) => x.id)).toEqual(['b', 'a', 'new']);
});
it('goes by what stands out when nearly all of a list is like that', () => {
  const scary = z({ a: 2, b: 1.9, c: 1.8, d: 1.7, worst: 4 });
  expect(spared(list('worst', 'a', 'b', 'c', 'd'), scary).map((x) => x.id)).toEqual(['d', 'c', 'b', 'a']);
});
it('looks for a mood in more than one word', () => {
  expect(avoidedText('Dark')).toBe('a dark, bleak and grim story');
  expect(avoidedText('clowns')).toBe('clowns');
});
