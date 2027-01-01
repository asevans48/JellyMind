import { LockLost, type IndexItem, type StoredItem } from '@jellymind/store';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect, PostgresStore, type Database } from '../src/index.ts';
import { createSharing, PostgresLock } from '../src/shared.ts';
import { PostgresViewers } from '../src/viewers.ts';
import { pglite } from './pglite.ts';

const LOCK_MS = 300;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const item = (id: string, title = id): StoredItem => ({
  hash: `${id} ${title}`, text: title, item: { id, type: 'Movie', title, genres: [], tags: [], people: [], studios: [], overview: '', collections: [] } satisfies IndexItem,
});

/** A process whose writes are held up on their way until told, after they got their number. */
function holdUp(db: Database, schema: string) {
  let go!: () => void;
  let numbered!: () => void;
  const [gate, has] = [new Promise<void>((r) => (go = r)), new Promise<void>((r) => (numbered = r))];
  const viewers = new PostgresViewers({
    ...db, run: async (sql, values) => {
      if (sql.includes('nextval')) return db.run(sql, values).finally(() => numbered());
      if (/^\s*(INSERT|WITH)/.test(sql)) await gate;
      return db.run(sql, values);
    },
  }, schema);
  return { viewers, has, go };
}

/** Two processes on one database. Here they take turns on one connection, so nothing really happens at once: see below for that. */
describe('two processes on one index', () => {
  let db: Database;
  let [a, b]: PostgresStore[] = [];
  let one: PostgresStore;
  let two: PostgresStore;
  beforeEach(async () => {
    db = await pglite();
    [a, b] = [await PostgresStore.open({ db, lockMs: LOCK_MS }), await PostgresStore.open({ db, lockMs: LOCK_MS })];
    [one, two] = [a, b] as [PostgresStore, PostgresStore];
    for (const s of [one, two]) s.shared.lock.required();
  });
  afterEach(() => db.close());

  it('lets one of them work, however often both ask', async () => {
    expect((await one.shared.look()).worker).toBeUndefined();
    // Opening it once more changes nothing.
    await PostgresStore.open({ db, lockMs: LOCK_MS });
    expect(await db.run('SELECT term FROM jellymind.worker')).toEqual([{ term: 0 }]);
    expect(await Promise.all([one, two, one].map((s, i) => s.shared.lock.take(`p${i}`)))).toEqual([true, false, true]);
    expect((await two.shared.look()).worker).toMatchObject({ name: 'p2', holds: true });
    expect(await two.shared.lock.renew()).toBe(false);
  });
  it('gives the work to another when the one that had it stops renewing, and not before', async () => {
    await one.shared.lock.take('one');
    for (let i = 0; i < 4; i++) {
      await wait(LOCK_MS / 3);
      expect(await one.shared.lock.renew()).toBe(true);
      expect(await two.shared.lock.take('two')).toBe(false);
    }
    await wait(LOCK_MS + 50);
    expect((await two.shared.look()).worker).toMatchObject({ name: 'one', holds: false });
    expect(await two.shared.lock.take('two')).toBe(true);
    expect(await one.shared.lock.renew()).toBe(false);
  });
  it('gives it up at once when told to stop', async () => {
    await one.shared.lock.take('one');
    await one.shared.lock.leave();
    expect(await two.shared.lock.take('two')).toBe(true);
    // Leaving again takes nothing from the other.
    await one.shared.lock.leave();
    expect(await two.shared.lock.renew()).toBe(true);
  });
  it('refuses every write of one that lost the lock and did not notice', async () => {
    await one.shared.lock.take('one');
    await one.upsert([item('a'), item('b')]);
    await one.putVectors('m', [{ id: 'a', text: 'a', vector: [1, 0] }]);
    await one.setState('themes', 'one');
    await wait(LOCK_MS + 50);
    // Out of time, but nobody else has it: still the only one.
    await one.setState('genres', 'one');
    await two.shared.lock.take('two');
    const { versions } = await two.shared.look();
    const late = [
      () => one.upsert([item('a', 'changed')]), () => one.remove(['a', 'b']), () => one.putVectors('m', [{ id: 'b', text: 'b', vector: [0, 1] }]), () => one.keepOnly([]),
      () => one.setState('themes', 'late'), () => one.setState('genres', 'late'),
    ];
    for (const write of late) await expect(write()).rejects.toThrow(LockLost);
    expect((await two.all()).map((i) => i.title).toSorted()).toEqual(['a', 'b']);
    expect(await two.coverage('m')).toEqual({ done: 1, total: 2 });
    expect([await two.getState('themes'), await two.getState('genres')]).toEqual(['one', 'one']);
    expect((await two.shared.look()).versions).toEqual(versions);
    // Not even after it knows, and the other one goes on.
    await one.shared.lock.renew();
    await expect(one.remove(['a'])).rejects.toThrow(LockLost);
    await two.remove(['a']);
    // What belongs to viewers, and to each process, needs no lock.
    await one.viewers.put({ source: 's', viewer: 'v' }, [{ kind: 'rating', id: 'a', value: 1 }]);
    await one.setState('ai-capacity:x', '4');
  });
  it('writes without asking for a lock where nobody uses one', async () => {
    const alone = await PostgresStore.open({ db });
    await alone.upsert([item('a')]);
    expect(await alone.all()).toHaveLength(1);
  });
  it('numbers each change, so that a process that missed some still sees that there were', async () => {
    await one.shared.lock.take('one');
    const start = (await two.shared.look()).versions;
    await one.upsert([item('a'), item('b')]);
    await one.putVectors('m', [{ id: 'a', text: 'a', vector: [1, 0] }]);
    const middle = (await two.shared.look()).versions;
    expect(middle).toEqual({ ...start, items: start.items + 1, vectors: start.vectors + 1 });
    await one.putVectors('m', [{ id: 'b', text: 'b', vector: [0, 1] }]);
    await one.setState('themes', '1');
    const end = (await two.shared.look()).versions;
    expect(end).toEqual({ items: middle.items, vectors: middle.vectors + 1, themes: start.themes + 1, genres: start.genres });
    expect([...(await two.shared.vectorsSince('m', ['Movie'], start.vectors)).keys()]).toEqual(['a', 'b']);
    expect([...(await two.shared.vectorsSince('m', ['Movie'], middle.vectors))]).toEqual([['b', [0, 1]]]);
    expect(await two.shared.items(['b', 'gone'])).toEqual([{ item: item('b').item, hash: 'b b' }]);
    // A number of its own is not used by a change that failed.
    await expect(one.putVectors('m', [{ id: 'a', text: 'a', vector: [Number.NaN, 1] }])).rejects.toThrow();
    expect((await two.shared.look()).versions).toEqual(end);
  });
  it('tells the time as the database has it', async () => {
    expect(Math.abs((await one.shared.look()).now - Date.now())).toBeLessThan(2000);
  });

  describe('writes for one viewer', () => {
    const ada = { source: 's', viewer: 'ada' };
    const rating = (value: number, id = 'a') => ({ kind: 'rating', id, value });
    const heldUp = () => holdUp(db, 'jellymind');
    it('end with the later one, though the earlier one arrives last', async () => {
      const slow = heldUp();
      const earlier = slow.viewers.put(ada, [rating(1), rating(1, 'only here')]);
      await slow.has;
      await two.viewers.put(ada, [rating(2)]);
      slow.go();
      await earlier;
      // The rest of the earlier one counts.
      expect(await one.viewers.rows(ada)).toEqual([rating(2), rating(1, 'only here')]);
      await one.viewers.put(ada, [rating(3)]);
      expect((await two.viewers.rows(ada))[0]).toEqual(rating(3));
    });
    it('do not bring back what was deleted after them, nor delete what was written after them', async () => {
      await two.viewers.put(ada, [rating(1), rating(1, 'b'), rating(1, 'c')]);
      await two.viewers.remove(ada, 'rating', ['b']);
      const put = heldUp();
      const earlier = put.viewers.put(ada, [rating(2), rating(2, 'b')]);
      await put.has;
      await two.viewers.remove(ada, 'rating');
      put.go();
      await earlier;
      expect(await two.viewers.rows(ada)).toEqual([]);
      const remove = heldUp();
      const removing = remove.viewers.remove(ada, 'rating');
      await remove.has;
      await two.viewers.put(ada, [rating(5)]);
      remove.go();
      await removing;
      expect(await two.viewers.rows(ada)).toEqual([rating(5)]);
    });
    it('stay deleted with everything else of their kind, also when they are the first of their row', async () => {
      const slow = heldUp();
      const earlier = slow.viewers.put(ada, [rating(1), rating(1, 'b'), { kind: 'list', id: 'a', value: 1 }]);
      await slow.has;
      await two.viewers.remove(ada, 'rating');
      slow.go();
      await earlier;
      for (const s of [one, two]) {
        expect(await s.viewers.rows(ada)).toEqual([{ kind: 'list', id: 'a', value: 1 }]);
        expect([await s.viewers.count(ada, 'rating', []), await s.viewers.count(ada, 'list', [])]).toEqual([0, 1]);
      }
      // An older copy does not bring them back, and a new write does.
      await two.viewers.add(ada, [rating(1), rating(7, 'c')]);
      await two.viewers.put(ada, [rating(2, 'b')]);
      expect((await one.viewers.rows(ada)).filter((r) => r.kind === 'rating')).toEqual([rating(2, 'b'), rating(7, 'c')]);
      expect(await one.viewers.count(ada, 'rating', [])).toBe(2);
    });
    it('stay deleted one by one as well, also when they are the first of their row', async () => {
      const slow = heldUp();
      const earlier = slow.viewers.put(ada, [rating(1), rating(1, 'b')]);
      await slow.has;
      await two.viewers.remove(ada, 'rating', ['a']);
      slow.go();
      await earlier;
      expect(await one.viewers.rows(ada)).toEqual([rating(1, 'b')]);
      // So does an older copy from a device that was asked for before, and not one asked for after.
      const copy = heldUp();
      const adding = copy.viewers.add(ada, [rating(1, 'c')]);
      await copy.has;
      await two.viewers.remove(ada, 'rating', ['c']);
      copy.go();
      await adding;
      expect(await one.viewers.rows(ada)).toEqual([rating(1, 'b')]);
      await two.viewers.add(ada, [rating(4, 'c')]);
      expect(await one.viewers.rows(ada)).toEqual([rating(1, 'b'), rating(4, 'c')]);
      // That one was there, so deleting it is for good.
      await two.viewers.remove(ada, 'rating', ['c']);
      await one.viewers.add(ada, [rating(4, 'c')]);
      expect(await one.viewers.rows(ada)).toEqual([rating(1, 'b')]);
      await one.viewers.put(ada, [rating(5)]);
      expect((await two.viewers.rows(ada))[0]).toEqual(rating(5));
    });
    it('leave nothing behind for a row that never came', async () => {
      const left = async () => (await db.run('SELECT id FROM jellymind.viewer_rows ORDER BY id')).map((r) => r['id']);
      await one.viewers.put(ada, [rating(1)]);
      // The first time anything is deleted it also tidies up, which finds nothing yet.
      await one.viewers.remove(ada, 'rating', ['a', 'never', 'never', 'nor this']);
      expect(await left()).toEqual(['a', 'never', 'nor this']);
      const viewers = one.viewers as PostgresViewers;
      await viewers.tidy();
      expect(await left()).toHaveLength(3);
      await two.viewers.put(ada, [rating(2, 'nor this')]);
      await viewers.tidy(-1000);
      // What was deleted after it was there stays marked.
      expect(await left()).toEqual(['a', 'nor this']);
      expect(await one.viewers.rows(ada)).toEqual([rating(2, 'nor this')]);
    });
    it('hold for a channel too, and the one that came too late is no error', async () => {
      const channel = (value: string, viewer = 'ada') => ({ id: 'c', viewer, shared: true, deleted: false, value });
      await two.viewers.putChannel('s', channel('first'));
      const slow = heldUp();
      const earlier = slow.viewers.putChannel('s', channel('earlier'));
      await slow.has;
      await two.viewers.putChannel('s', channel('later'));
      slow.go();
      expect(await earlier).toBe(true);
      expect((await one.viewers.channel('s', 'c'))?.value).toBe('later');
      expect(await one.viewers.putChannel('s', channel('taken', 'ben'))).toBe(false);
    });
  });
  it('adds what is new to the tables of an earlier version, and keeps their rows', async () => {
    const who = { source: 's', viewer: 'v' };
    await one.viewers.put(who, [{ kind: 'rating', id: 'a', value: 1 }]);
    await db.run('ALTER TABLE jellymind.viewer_rows DROP COLUMN written, DROP COLUMN early');
    await db.run('ALTER TABLE jellymind.vectors DROP COLUMN written');
    await db.run('DROP TABLE jellymind.worker, jellymind.versions');
    const again = await PostgresStore.open({ db });
    expect(await again.viewers.rows(who)).toHaveLength(1);
    await again.viewers.put(who, [{ kind: 'rating', id: 'a', value: 2 }]);
    expect((await again.viewers.rows(who))[0]?.value).toBe(2);
    await again.viewers.remove(who, 'rating', ['a', 'b']);
    expect(await again.viewers.rows(who)).toEqual([]);
    expect((await again.shared.look()).versions.items).toBe(0);
  });
});

/** What only shows with several connections. CI has a server for it. */
const url = process.env['JELLYMIND_TEST_DATABASE_URL'];
describe.skipIf(!url)('two processes on a Postgres server', () => {
  const schema = `jellymind_shared_${process.pid}`;
  const opened: PostgresStore[] = [];
  const open = async (lockMs = 1000) => {
    const s = await PostgresStore.open({ db: connect(url ?? ''), quick: connect(url ?? '', { most: 2 }), schema, lockMs });
    s.shared.lock.required();
    opened.push(s);
    return s;
  };
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((s) => s.close()));
    const db = connect(url ?? '');
    await db.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.close();
  });

  it('gives the lock to exactly one of many that ask at the same moment', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => open()));
    const got = await Promise.all(all.map((s, i) => s.shared.lock.take(`p${i}`)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });
  it('gives it to one of them on a database where nobody ever had it, time after time, and refuses the others without an error', async () => {
    // Connections that are open already, or they would not ask at the same moment.
    const all = Array.from({ length: 8 }, () => connect(url ?? '', { most: 1 }));
    await Promise.all(all.map((db) => db.run('SELECT 1')));
    const [first] = all as [Database];
    const wrong: unknown[] = [];
    for (let round = 0; round < 40; round++) {
      const fresh = `${schema}_${round}`;
      try {
        await first.transaction(async (run) => {
          await run(`CREATE SCHEMA ${fresh}`);
          await createSharing(run, fresh);
        });
        const got = await Promise.allSettled(all.map((db, i) => new PostgresLock(db.run, fresh).take(`p${i}`)));
        const failed = got.flatMap((g) => (g.status === 'rejected' ? [String(g.reason)] : []));
        const taken = got.filter((g) => g.status === 'fulfilled' && g.value).length;
        if (failed.length || taken !== 1) wrong.push({ round, taken, failed });
      } finally {
        await first.run(`DROP SCHEMA IF EXISTS ${fresh} CASCADE`);
      }
    }
    await Promise.all(all.map((db) => db.close()));
    expect(wrong).toEqual([]);
  }, 30_000);
  it('makes whoever takes over wait for a write that is under way, but not the renewal', async () => {
    const [old, next] = [await open(300), await open(300)];
    await old.shared.lock.take('old');
    const db = connect(url ?? '');
    let end!: () => void;
    let begun!: () => void;
    const [held, has] = [new Promise<void>((r) => (end = r)), new Promise<void>((r) => (begun = r))];
    const writing = db.transaction(async (run) => {
      await old.shared.lock.check(run);
      begun();
      await held;
    });
    await has;
    const from = performance.now();
    expect(await old.shared.lock.renew()).toBe(true);
    expect(performance.now() - from).toBeLessThan(250);
    await wait(400);
    let taken = false;
    const taking = next.shared.lock.take('next').then((yes) => (taken = yes));
    await wait(300);
    expect(taken).toBe(false);
    end();
    await writing;
    await taking;
    expect(taken).toBe(true);
    await expect(old.upsert([item('a')])).rejects.toThrow(LockLost);
    await db.close();
  });
  it('keeps a row deleted though the write that makes it arrives last, and never has two block each other', async () => {
    const [a, b] = [await open(), await open()];
    const who = { source: 's', viewer: 'v' };
    const later = (id: string, value: unknown) => ({ kind: 'later', id, value });
    const db = connect(url ?? '');
    for (let round = 0; round < 10; round++) {
      const slow = holdUp(db, schema);
      const earlier = slow.viewers.put(who, [later(`x${round}`, 1), later(`y${round}`, 1)]);
      await slow.has;
      await b.viewers.remove(who, 'later', [`x${round}`]);
      slow.go();
      await earlier;
      expect((await a.viewers.rows(who)).filter((r) => r.id.endsWith(String(round))).map((r) => r.id)).toEqual([`y${round}`]);
    }
    // Many at once, in different orders, for rows that are there and not.
    const ids = Array.from({ length: 30 }, (_, i) => `m${i}`);
    await Promise.all(Array.from({ length: 40 }, (_, i) => {
      const some = (i % 3 ? ids : ids.toReversed()).filter((_id, n) => (n + i) % 4);
      const { viewers } = i % 2 ? a : b;
      return i % 5 === 4 ? viewers.remove(who, 'later') : i % 2 === (i >> 2) % 2 ? viewers.put(who, some.map((id) => later(id, i))) : viewers.remove(who, 'later', some);
    }));
    await (b.viewers as PostgresViewers).tidy(-1000);
    expect(await a.viewers.rows(who)).toEqual(await b.viewers.rows(who));
    await b.viewers.remove(who, 'later', ids);
    expect((await a.viewers.rows(who)).filter((r) => r.id.startsWith('m'))).toEqual([]);
    await db.close();
  });
  it('ends with the later of two writes, whatever connection is faster', async () => {
    const [a, b] = [await open(), await open()];
    const who = { source: 's', viewer: 'v' };
    for (let round = 0; round < 20; round++) {
      const all = Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).viewers.put(who, [{ kind: 'rating', id: `r${round}`, value: i }]));
      await Promise.all([...all, a.viewers.remove(who, 'list'), b.viewers.put(who, [{ kind: 'list', id: 'x', value: round }, { kind: 'list', id: 'y', value: round }])]);
      await b.viewers.put(who, [{ kind: 'rating', id: `r${round}`, value: 'last' }]);
      expect((await a.viewers.rows(who)).find((r) => r.id === `r${round}`)?.value).toBe('last');
    }
  });
});
