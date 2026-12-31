import type { Look, Shared, WorkerLock } from '@jellymind/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Shift, type Role } from '../src/shift.ts';

/** The database, as far as the lock goes. `reach` says which processes it can be reached from. */
let row: { holder: string; name: string; until: number } | undefined;
let cut: Set<string>;
let log: string[];
const FOR_MS = 20_000;
/** Which processes work right now, and the most there ever were. */
let working: string[];
let most: number;
const open: Shift[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  [row, cut, log, working, most] = [undefined, new Set(), [], [], 0];
});
afterEach(async () => {
  const closing = Promise.all(open.splice(0).map((s) => s.close()));
  await vi.advanceTimersByTimeAsync(5000);
  await closing;
  vi.useRealTimers();
});

function shared(me: string): Shared {
  const reach = async () => {
    if (cut.has(me)) throw new Error('no route');
  };
  const lock: WorkerLock = {
    forMs: FOR_MS, required: () => {},
    take: async (name) => {
      await reach();
      if (row && row.until > Date.now() && row.holder !== me) return false;
      row = { holder: me, name, until: Date.now() + FOR_MS };
      return true;
    },
    renew: async () => {
      await reach();
      if (row?.holder !== me) return false;
      row.until = Date.now() + FOR_MS;
      return true;
    },
    leave: async () => {
      await reach();
      if (row?.holder === me) row.until = 0;
    },
  };
  return {
    lock, items: async () => [], vectorsSince: async () => new Map(),
    look: async (): Promise<Look> => {
      await reach();
      return { now: Date.now() + 5000, versions: { items: 1, vectors: 0, themes: 0, genres: 0 }, ...(row ? { worker: { name: row.name, holds: row.until > Date.now(), mine: row.holder === me, since: '' } } : {}) };
    },
  };
}
/** `ends` is how long its work takes to stop. */
async function process(name: string, role: Role, ends = 0) {
  const seen: Look[] = [];
  const shift = new Shift({
    shared: shared(name), role, name, log: (l) => log.push(`${name}: ${l}`), catchUp: async (l) => void seen.push(l),
    work: async (signal) => {
      working.push(name);
      most = Math.max(most, working.length);
      await new Promise<void>((done) => signal.addEventListener('abort', () => setTimeout(done, ends)));
      working = working.filter((w) => w !== name);
    },
  });
  open.push(shift);
  await shift.start();
  return { shift, seen };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it('has one process work, and the others say who it is', async () => {
  const a = await process('a', 'both');
  const b = await process('b', 'worker');
  const c = await process('c', 'api');
  await pass(120_000);
  expect(working).toEqual(['a']);
  expect(most).toBe(1);
  expect(a.shift.status()).toMatchObject({ role: 'both', working: true });
  expect(b.shift.status()).toMatchObject({ role: 'worker', working: false, worker: { name: 'a' } });
  expect(log).toEqual(['a: This process does the background work', 'b: The background work is done by a', 'c: The background work is done by a']);
  // One that works knows what it did. The others look every two seconds.
  expect(a.seen).toHaveLength(1);
  expect(c.seen.length).toBeGreaterThan(55);
});
it('never makes a process work that only answers, and says that nobody does', async () => {
  const c = await process('c', 'api');
  await pass(60_000);
  expect(working).toEqual([]);
  expect(c.shift.status().worker).toBeUndefined();
  expect(log).toHaveLength(1);
  expect(log[0]).toContain('Nobody does the background work at the moment');
});
it('takes over within 22 seconds from one that can no longer reach the database, which has stopped by then', async () => {
  await process('a', 'worker');
  await process('b', 'worker');
  await pass(60_000);
  cut.add('a');
  const from = Date.now();
  while (!working.includes('b') && Date.now() - from < 60_000) await pass(100);
  expect(Date.now() - from).toBeLessThanOrEqual(22_000);
  expect(working).toEqual(['b']);
  expect(most).toBe(1);
  expect(log).toContain('a: This process does not do the background work any more: the database has not answered for too long');
  expect(log).toContain('b: This process does the background work from now on. a did it before');
  // Back again, it leaves the work where it is.
  cut.delete('a');
  await pass(60_000);
  expect(working).toEqual(['b']);
  expect(log).toContain('a: The background work is done by b');
});
it('goes on through a short silence', async () => {
  await process('a', 'worker');
  await process('b', 'worker');
  await pass(30_000);
  cut.add('a');
  await pass(9000);
  cut.delete('a');
  await pass(60_000);
  expect(working).toEqual(['a']);
  expect(log.filter((l) => l.includes('any more'))).toEqual([]);
});
it('stops as soon as it hears that another one has the lock', async () => {
  await process('a', 'worker');
  // As after the machine slept.
  row = { holder: 'z', name: 'z', until: Date.now() + 1e9 };
  await pass(5100);
  expect(working).toEqual([]);
  expect(log.at(-1)).toContain('another one has taken over');
});
it('does not begin again before its earlier work has ended', async () => {
  await process('a', 'worker', 40_000);
  cut.add('a');
  await pass(16_000);
  cut.delete('a');
  await pass(20_000);
  // Told to stop at 15 seconds, it takes until 55.
  expect(row?.until).toBeLessThan(Date.now());
  expect(most).toBe(1);
  await pass(30_000);
  expect(working).toEqual(['a']);
  expect(most).toBe(1);
});
it('gives the lock back when it stops, so that another one goes on within two seconds', async () => {
  const a = await process('a', 'both');
  await process('b', 'both');
  const closing = a.shift.close();
  await pass(2100);
  await closing;
  expect(working).toEqual(['b']);
  expect(most).toBe(1);
});
it('looks again after the database was away, and says so once', async () => {
  await process('a', 'worker');
  const c = await process('c', 'api');
  cut.add('c');
  await pass(60_000);
  expect(c.shift.status().silentSince).toBeDefined();
  const before = c.seen.length;
  cut.delete('c');
  await pass(2100);
  expect(c.seen.length).toBeGreaterThan(before);
  expect(c.shift.status().silentSince).toBeUndefined();
  expect(log.filter((l) => l.startsWith('c: The database'))).toEqual(['c: The database does not answer, so changes to the library are not noticed: no route', 'c: The database answers again']);
});
it('uses the clock of the database', async () => {
  const { shift } = await process('a', 'api');
  expect(shift.now().getTime() - Date.now()).toBe(5000);
});
