import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeConformance } from '@jellymind/store/conformance';
import { expect, it } from 'vitest';
import { connect, PostgresStore, type Database } from '../src/index.ts';
import { PostgresViewers } from '../src/viewers.ts';
import { pglite } from './pglite.ts';

storeConformance('Postgres', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'jellymind-postgres-'));
  return {
    open: async () => PostgresStore.open({ db: await pglite(folder) }),
    before: async () => {
      const db = await pglite(folder);
      await db.run('DROP TABLE jellymind.viewer_rows, jellymind.channels');
      await db.close();
    },
    clean: async () => rmSync(folder, { recursive: true, force: true }),
  };
});

/** The same suite against a real server, when one is given. It uses and removes a schema of its own. */
const url = process.env['JELLYMIND_TEST_DATABASE_URL'];
if (url) {
  storeConformance('Postgres server', async () => {
    const schema = `jellymind_test_${process.pid}`;
    return {
      open: () => PostgresStore.open({ db: connect(url), schema }),
      before: async () => {
        const db = connect(url);
        await db.run(`DROP TABLE ${schema}.viewer_rows, ${schema}.channels`);
        await db.close();
      },
      clean: async () => {
        const db = connect(url);
        await db.run(`DROP SCHEMA ${schema} CASCADE`);
        await db.close();
      },
    };
  });
}

it('keeps two viewers in one database apart', async () => {
  const db = await pglite();
  const shared: Database = { ...db, close: async () => {} };
  const [a, b] = [await PostgresStore.open({ db: shared, schema: 'one' }), await PostgresStore.open({ db: shared, schema: 'two' })];
  await a.setState('x', '1');
  expect(await b.getState('x')).toBeUndefined();
  await db.close();
});
it('refuses a schema name that is not a plain name', async () => {
  await expect(PostgresStore.open({ db: {} as Database, schema: 'a; drop table x' })).rejects.toThrow('schema name');
});
it('stores text that Postgres cannot hold as it is', async () => {
  const store = await PostgresStore.open({ db: await pglite() });
  const nul = String.fromCodePoint(0);
  await store.upsert([{ hash: 'h', text: 't', item: { id: 'a', type: 'Movie', title: `Odd${nul} One`, genres: [], tags: [], people: [], studios: [], overview: 'Amélie', collections: [] } }]);
  expect((await store.all())[0]?.title).toBe('Odd One');
  expect(await store.lexical('amelie', {}, 5)).toHaveLength(1);
  await store.close();
});
it('does not repeat the address when the server cannot be reached', async () => {
  const e = await PostgresStore.open({ db: connect('postgres://someone:hunter2@127.0.0.1:1/x') }).catch((x: unknown) => x as Error);
  expect(String(e) + JSON.stringify(e)).not.toContain('hunter2');
});

it('sends the writes of one viewer one after another, as they were asked for, while others do not wait', async () => {
  // A pool hands each statement to whichever connection is free. Here the first asked for is the slowest to arrive.
  const arrived: string[] = [];
  let [under, most, calls, numbers] = [0, 0, 0, 0];
  const run = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('nextval')) return [{ number: String(++numbers) }];
    const wait = 40 - 10 * calls++;
    if (values[1] === 'ada') most = Math.max(most, ++under);
    await new Promise((done) => setTimeout(done, Math.max(wait, 0)));
    arrived.push(`${String(values[1])} ${String(values[2])}`);
    if (values[1] === 'ada') under--;
    return [];
  };
  const viewers = new PostgresViewers({ run, transaction: (work) => work(run), close: async () => {} }, 'jellymind');
  const [ada, ben] = [{ source: 's', viewer: 'ada' }, { source: 's', viewer: 'ben' }];
  const put = (who: typeof ada, n: number) => viewers.put(who, [{ kind: 'rating', id: 'a', value: n }]);
  await Promise.all([put(ada, 1), put(ben, 9), put(ada, 2), viewers.remove(ada, 'rating'), put(ada, 3)]);
  const of = (name: string) => arrived.filter((a) => a.startsWith(name));
  expect(of('ada')).toEqual(['ada [{"kind":"rating","id":"a","value":1}]', 'ada [{"kind":"rating","id":"a","value":2}]', 'ada rating', 'ada [{"kind":"rating","id":"a","value":3}]']);
  expect(most).toBe(1);
  // Ben's was asked for second and is there before Ada's first has finished.
  expect(arrived[0]).toMatch(/^ben/);
  // One that fails does not hold up the next.
  const failing = new PostgresViewers({ run: async (sql, values = []) => sql.includes('nextval') ? [{ number: '1' }] : (String(values[2]).includes('"value":1') ? Promise.reject(new Error('no')) : []), transaction: (work) => work(run), close: async () => {} }, 'jellymind');
  const both = await Promise.allSettled([failing.put(ada, [{ kind: 'rating', id: 'a', value: 1 }]), failing.put(ada, [{ kind: 'rating', id: 'a', value: 2 }])]);
  expect(both.map((b) => b.status)).toEqual(['rejected', 'fulfilled']);
});
