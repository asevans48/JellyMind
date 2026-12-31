import { FakeEmbedder, type Embedder } from '@jellymind/ai';
import { EMPTY_PLAN, loadConfig } from '@jellymind/contracts';
import { Core, type IndexItem, type PlanAnswer } from '@jellymind/core';
import { MOCK_API_KEY, MOCK_CHILD, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { PostgresStore, type Database } from '@jellymind/store-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { item, LIBRARY } from '../../../packages/core/test/library.ts';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type RunOptions, type Running } from '../src/run.ts';
import type { Role, ShiftStatus } from '../src/shift.ts';

/** One database that several stores use, each of which would close it. */
let db: Database;
let end: () => Promise<void>;
beforeEach(async () => {
  const real = await pglite();
  end = () => real.close();
  db = { ...real, close: async () => {} };
});
afterEach(() => end());

describe('an index that another process fills', () => {
  let store: PostgresStore;
  let leader: Core;
  let follower: Core;
  const catchUp = async (core = follower) => core.catchUp(await store.shared.look());
  const open = async (embedders: Embedder[] = [new FakeEmbedder()]) => Core.open({ store: await PostgresStore.open({ db }), embedders, follows: true });
  const put = async (items: IndexItem[]) => {
    await leader.put(items);
    await leader.settle(items.map((i) => i.id));
    await leader.embedded();
  };
  beforeEach(async () => {
    store = await PostgresStore.open({ db });
    [leader, follower] = [await open(), await open()];
    await leader.lead();
  });
  afterEach(async () => {
    await leader.close();
    await follower.close();
  });
  const titles = async (words: string, core = follower) => (await core.search(words)).titles.map((t) => t.id);

  it('is the same in both after a look, by name and by meaning, and nothing is read without a change', async () => {
    await put(LIBRARY);
    expect(follower.items.size).toBe(0);
    expect(await catchUp()).toBe(true);
    expect(follower.items).toEqual(leader.items);
    expect(follower.status()).toMatchObject({ items: LIBRARY.length, usable: true, embedders: [{ done: LIBRARY.length, working: false }] });
    for (const words of ['night ferry', 'mara voss', 'passenger lost between harbours']) expect(await follower.search(words)).toEqual(await leader.search(words));
    expect(await catchUp()).toBe(false);
  });
  it('gets what is new, changed and gone, also after many looks that failed', async () => {
    await put(LIBRARY);
    await catchUp();
    // Reads all the vectors now, and only the new ones later.
    await follower.titleVectors();
    const more = item('cellar', 'The Cellar', { year: 2001, genres: ['Horror'], overview: 'Something breathes under the stairs.' });
    const kept = LIBRARY.filter((i) => i.id !== 'ferry').map((i) => (i.id === 'tide' ? { ...i, title: 'High Water', overview: 'An accountant repairs clocks.' } : i));
    // Four changes, of which this one hears nothing.
    await put([...LIBRARY, more]);
    await put([...kept, more]);
    await put([...kept, more, item('extra', 'Extra')]);
    await put([...kept, more]);
    expect(await catchUp()).toBe(true);
    expect(follower.items).toEqual(leader.items);
    expect(await titles('high water')).toContain('tide');
    expect(await titles('night ferry')).not.toContain('ferry');
    const [mine, theirs] = [await follower.titleVectors(), await leader.titleVectors()];
    expect(new Map([...(mine?.map ?? [])].toSorted())).toEqual(new Map([...(theirs?.map ?? [])].toSorted()));
  });
  it('does not lose a change when a look fails half way', async () => {
    await put(LIBRARY);
    await catchUp();
    const [other] = [await open()];
    await catchUp(other);
    await put([...LIBRARY, item('new', 'Brand New')]);
    const failing = vi.spyOn(PostgresStore.prototype, 'hashes').mockRejectedValueOnce(new Error('gone'));
    await expect(catchUp(other)).rejects.toThrow('gone');
    failing.mockRestore();
    expect(other.items.has('new')).toBe(false);
    await catchUp(other);
    expect(other.items.has('new')).toBe(true);
    await other.close();
  });
  it('is not touched by the one that follows', async () => {
    await put(LIBRARY);
    await catchUp();
    const { versions } = await store.shared.look();
    await follower.themes();
    await follower.search('a passenger');
    expect((await store.shared.look()).versions).toEqual(versions);
  });
  it('is taken over with all that is in it, and followed again by the one before', async () => {
    await put(LIBRARY.slice(0, 5));
    await catchUp();
    await leader.follow();
    await follower.lead();
    [leader, follower] = [follower, leader];
    await put(LIBRARY);
    expect(await catchUp()).toBe(true);
    expect(follower.items).toEqual(leader.items);
    expect(leader.items.size).toBe(LIBRARY.length);
  });
});

describe('two servers on one database', () => {
  const LOCK_MS = 1200;
  let mock: MockJellyfin;
  let running: Running[];
  let logs: Record<string, string[]>;
  const tokens: string[] = [];
  beforeEach(async () => {
    [running, logs] = [[], {}];
    mock = await new MockJellyfin({ tells: true }).start();
    tokens.length = 0;
    for (const { username, password } of [MOCK_USER, MOCK_CHILD]) {
      const r = await fetch(`${mock.url}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: username, Pw: password }) });
      tokens.push(((await r.json()) as { AccessToken: string }).AccessToken);
    }
  });
  afterEach(async () => {
    await Promise.all(running.map((r) => r.close(0)));
    await mock.stop();
  });
  const start = async (name: string, role: Role | undefined, more: Partial<RunOptions> = {}) => {
    const log = (logs[name] = [] as string[]);
    const server = await run({
      config: loadConfig({ JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' }), role,
      host: '127.0.0.1', port: 0, file: ':memory:', vendor: '', builtIn: async () => new FakeEmbedder(), store: await PostgresStore.open({ db, lockMs: LOCK_MS }), log: (l) => log.push(l), ...more,
    });
    running.push(server);
    return server;
  };
  const stop = async (server: Running) => {
    running = running.filter((r) => r !== server);
    await server.close();
  };
  const ask = async (server: Running, route: string, body?: unknown, who = 0) => {
    const r = await fetch(`${server.url}/v1/${route}`, { headers: { Authorization: `Bearer ${tokens[who]}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, ...((await r.json()) as { ok?: unknown; problem?: string }) };
  };
  const shiftOf = async (server: Running, who = 0) => ((await ask(server, 'status', undefined, who)).ok as { process: ShiftStatus }).process;
  const read = (name: string) => logs[name]?.filter((l) => l.startsWith('Read ')).length;

  it('has one read the library and the other answer from what it read', async () => {
    const worker = await start('worker', 'worker');
    await worker.synced;
    await worker.core.embedded();
    const asked = mock.requests.length;
    const api = await start('api', 'api');
    await api.synced;
    // Only who the server is.
    expect(mock.requests.slice(asked).map((r) => r.route).filter((r) => r.includes('Items'))).toEqual([]);
    expect([read('worker'), read('api')]).toEqual([1, 0]);
    const found = (await ask(api, 'find', { plan: { ...EMPTY_PLAN, semanticQuery: 'night ferry' } })).ok as PlanAnswer;
    expect(api.core.items.get(found.titles[0]?.id ?? '')?.title).toBe('Night Ferry');
    expect(await shiftOf(api)).toMatchObject({ role: 'api', working: false, worker: { since: expect.any(String) } });
    // What the machines are called is only for an administrator.
    expect((await shiftOf(api, 1)).worker).toEqual({ since: expect.any(String) });
    expect(await shiftOf(worker)).toMatchObject({ role: 'worker', working: true });
    expect(await ask(worker, 'find', { plan: EMPTY_PLAN })).toMatchObject({ status: 404, problem: expect.stringContaining('only does the background work') });
    expect((await fetch(`${worker.url}/health`)).status).toBe(200);
    expect(logs['worker']).toContain('This process does the background work');
    expect(logs['api']?.join()).toContain('The background work is done by');
  });
  it('reads in one what a viewer saved in the other', async () => {
    const [a, b] = [await start('a', 'both'), await start('b', 'api')];
    await a.synced;
    const id = mock.titles[0]?.Id ?? '';
    for (const [i, [to, from]] of ([[a, b], [b, a], [a, b]] as const).entries()) {
      expect((await ask(to, 'mine/put', { rows: [{ kind: 'rating', id, value: { stars: i + 1 } }] })).status).toBe(200);
      expect((await ask(from, 'mine')).ok).toMatchObject({ rows: [{ kind: 'rating', id, value: { stars: i + 1 } }] });
    }
  });
  it('hands the work over when the one that does it stops, and a change to the library still gets everywhere', async () => {
    const first = await start('first', undefined);
    await first.synced;
    const [second, api] = [await start('second', undefined), await start('api', 'api')];
    expect((await shiftOf(second)).working).toBe(false);
    await stop(first);
    await vi.waitFor(async () => expect((await shiftOf(second)).working).toBe(true), { timeout: 4000 });
    await vi.waitFor(() => expect(read('second')).toBe(1), { timeout: 4000 });
    const title = mock.titles.find((t) => t.Type === 'Movie');
    if (!title) throw new Error('no movie');
    await vi.waitFor(() => expect(mock.listening).toBe(1), { timeout: 4000 });
    mock.titles.push({ ...title, Id: 'f'.repeat(32), Name: 'Entirely New' });
    mock.tell({ added: ['f'.repeat(32)] });
    await vi.waitFor(() => expect(api.core.items.get('f'.repeat(32))?.title).toBe('Entirely New'), { timeout: 12_000, interval: 100 });
  }, 25_000);
  it('gives the work back when the port is taken', async () => {
    const api = await start('api', 'api');
    const port = Number(new URL(api.url).port);
    await expect(start('worker', 'worker', { port })).rejects.toThrow('EADDRINUSE');
    const from = performance.now();
    await start('next', 'worker');
    expect(performance.now() - from).toBeLessThan(LOCK_MS);
    expect(logs['next']?.[0]).toContain('This process does the background work');
  });
  it('is refused for one that cannot share its database', async () => {
    await expect(start('api', 'api', { store: { close: async () => {} } as never })).rejects.toThrow('needs a Postgres database');
  });
});
