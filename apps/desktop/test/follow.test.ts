import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Follower } from '../src/main/follow.ts';

let server = 'a';
let away = false;
let reads: boolean[] = [];
let follower: Follower;
beforeEach(() => {
  vi.useFakeTimers();
  [server, away, reads] = ['a', false, []];
  follower = new Follower({
    fingerprint: async () => {
      if (away) throw new Error('away');
      return server;
    },
    read: async (titles) => {
      if (away) throw new Error('away');
      reads.push(titles);
    },
    everyMs: 60_000, soonMs: 1000,
  });
});
afterEach(() => {
  follower.close();
  vi.useRealTimers();
});
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);

it('looks at intervals, and reads only when something is different', async () => {
  await minutes(1);
  expect(reads).toEqual([true]);
  await minutes(5);
  expect(reads).toEqual([true]);
  server = 'b';
  await minutes(1);
  expect(reads).toEqual([true, true]);
  // Now and then it reads anyway, for lists and watch history.
  await minutes(12);
  expect(reads).toHaveLength(3);
});

it('reads once for a burst of changes, and does not lose that titles were among them', async () => {
  follower.changed(true);
  follower.changed(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(reads).toEqual([true]);
  follower.changed(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(reads).toEqual([true, false]);
  await minutes(1);
  expect(reads).toHaveLength(2);
});

it('catches up once a server that was away is back', async () => {
  await minutes(1);
  away = true;
  follower.changed(true);
  await minutes(3);
  expect(reads).toHaveLength(1);
  away = false;
  await minutes(1);
  expect(reads).toEqual([true, true]);
});

it('stops when closed', async () => {
  follower.changed(true);
  follower.close();
  await minutes(3);
  expect(reads).toEqual([]);
});
