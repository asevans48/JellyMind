import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FakeEmbedder } from '@jellymind/ai';
import { loadConfig, MOST, type Mine, type MineRow, type ServerChannel } from '@jellymind/contracts';
import { CHILD_USER_ID, LIBRARY, MOCK_API_KEY, MOCK_CHILD, MOCK_OTHER, MOCK_USER, MockJellyfin, OTHER_USER_ID, USER_ID } from '@jellymind/jellyfin-mock';
import type { SearchStore } from '@jellymind/store';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../src/run.ts';

const ftsExtension = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
const stores: [string, () => Promise<SearchStore>][] = [
  ['Postgres', async () => PostgresStore.open({ db: await pglite() })],
  ...(existsSync(ftsExtension) ? [['DuckDB', () => DuckDbStore.open({ path: ':memory:', ftsExtension })] as [string, () => Promise<SearchStore>]] : []),
];
const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
const [orbit, ferry, tide, kite] = ['The Long Orbit', 'Night Ferry', 'Low Tide', 'Kite Season'].map(id) as [string, string, string, string];
const rating = (title: string, stars: number): MineRow => ({ kind: 'rating', id: title, value: { stars } });

describe.each(stores)('what a server keeps for its viewers, on %s', (_name, open) => {
  let mock: MockJellyfin;
  let server: Running;
  const tokens: Record<string, string> = {};
  beforeAll(async () => {
    mock = await new MockJellyfin().start();
    server = await run({
      config: loadConfig({ JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' }),
      host: '127.0.0.1', port: 0, file: ':memory:', vendor: '', builtIn: async () => new FakeEmbedder(), store: await open(),
    });
    await server.synced;
    // One sign-in for each role. The administrator is the same person as `other`, with rights given later.
    for (const [name, user] of [['demo', MOCK_USER], ['child', MOCK_CHILD], ['other', MOCK_OTHER], ['admin', MOCK_OTHER]] as const) {
      if (name === 'admin') mock.administrators.add(OTHER_USER_ID);
      const r = await fetch(`${mock.url}/Users/AuthenticateByName`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: user.username, Pw: user.password }),
      });
      tokens[name] = ((await r.json()) as { AccessToken: string }).AccessToken;
      // What the server knows of this token is from before the next one gets more rights.
      await mine(name);
    }
  });
  afterAll(async () => {
    expect(mock.writes.every((w) => w.route === 'POST /Users/AuthenticateByName')).toBe(true);
    await server.close();
    await mock.stop();
  });

  async function call<T>(who: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; ok: T; problem?: string }> {
    const r = await fetch(`${server.url}/v1/${route}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${tokens[who] ?? who}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, ...((await r.json()) as { ok: T; problem?: string }) };
  }
  const mine = async (who: string, headers?: Record<string, string>) => {
    const { status, ok } = await call<Mine>(who, 'mine', undefined, headers);
    expect(status).toBe(200);
    return ok;
  };
  const put = (who: string, ...rows: MineRow[]) => call<MineRow[]>(who, 'mine/put', { rows });
  const rowsOf = async (who: string, kind: string) => (await mine(who)).rows.filter((r) => r.kind === kind);
  const save = (who: string, channel: object, shared?: boolean) => call<ServerChannel>(who, 'channels/save', { channel: { seed: 1, ...channel }, ...(shared === undefined ? {} : { shared }) });
  const channel = async (who: string, of: string) => (await mine(who)).channels.find((c) => c.channel.id === of);

  it('keeps rows for the viewer who sent them, and shows them to nobody else', async () => {
    expect((await put('demo', rating(orbit, 5), { kind: 'later', id: kite, value: { rank: 1 } })).status).toBe(200);
    await put('other', rating(orbit, 1));
    expect(await rowsOf('demo', 'rating')).toEqual([rating(orbit, 5)]);
    expect(await rowsOf('other', 'rating')).toEqual([rating(orbit, 1)]);
    expect((await mine('child')).rows).toEqual([]);
    // Neither can one take away what is another's.
    await call('other', 'mine/remove', { kind: 'rating', ids: [orbit] });
    await call('child', 'mine/remove', { kind: 'later', all: true });
    expect((await mine('demo')).rows).toEqual([{ kind: 'later', id: kite, value: { rank: 1 } }, rating(orbit, 5)]);
  });
  it('keeps the genres a viewer changed by hand', async () => {
    const genres = (added: string[], removed: string[]): MineRow => ({ kind: 'genres', id: tide, value: { added, removed } });
    expect((await put('demo', genres(['Comedy'], []))).status).toBe(200);
    await put('demo', genres(['Comedy', 'Children\'s'], ['Sci-fi']));
    expect(await rowsOf('demo', 'genres')).toEqual([genres(['Comedy', 'Children\'s'], ['Sci-fi'])]);
    expect(await rowsOf('other', 'genres')).toEqual([]);
    expect((await put('demo', genres(Array.from({ length: MOST.genres + 1 }, (_, i) => `g${i}`), []))).status).toBe(400);
    await call('demo', 'mine/remove', { kind: 'genres', all: true });
    expect(await rowsOf('demo', 'genres')).toEqual([]);
  });
  it('goes by the sign-in, whatever a request says about who is asking', async () => {
    const claims = { viewer: USER_ID, userId: USER_ID, user: USER_ID, source: 'mock' };
    const as = { 'X-JellyMind-User': USER_ID };
    expect((await mine('child', as)).rows).toEqual([]);
    expect((await call<Mine>('child', `mine?${new URLSearchParams(claims)}`)).ok.rows).toEqual([]);
    expect((await call('child', 'mine/put', { rows: [rating(orbit, 2)], ...claims }, as)).status).toBe(200);
    await call('child', 'mine/remove', { kind: 'rating', ids: [orbit], ...claims }, as);
    await call('child', `mine/remove?${new URLSearchParams(claims)}`, { kind: 'later', all: true, ...claims }, as);
    const own = (await save('child', { title: 'Child', items: [kite], ...claims })).ok.channel.id;
    expect(await channel('demo', own)).toBeUndefined();
    expect((await mine('demo')).rows).toHaveLength(2);
    expect((await mine('child')).rows).toEqual([]);
    await call('child', 'channels/remove', { id: own });
    // An API key belongs to nobody. It speaks for the user it names, who has to be one.
    expect((await mine(MOCK_API_KEY, as)).rows).toHaveLength(2);
    expect((await mine(MOCK_API_KEY, { 'X-JellyMind-User': CHILD_USER_ID })).rows).toEqual([]);
    expect((await call(MOCK_API_KEY, 'mine')).status).toBe(401);
    expect((await call(MOCK_API_KEY, 'mine', undefined, { 'X-JellyMind-User': 'f'.repeat(32) })).status).toBe(401);
    expect((await fetch(`${server.url}/v1/mine`)).status).toBe(401);
    expect((await call('not-a-token', 'mine/put', { rows: [rating(orbit, 1)] })).status).toBe(401);
  });
  it('says when nothing is new, and dates marks by its own clock', async () => {
    const { version } = await mine('demo');
    expect((await call<Mine | null>('demo', `mine?known=${version}`)).ok).toBeNull();
    const { ok } = await put('demo', { kind: 'watched', id: ferry, value: { played: true, position: 0, at: '2001-01-01T00:00:00.000Z' } });
    const [row] = ok;
    expect(Date.now() - Date.parse(row?.kind === 'watched' ? (row.value.at ?? '') : '')).toBeLessThan(10_000);
    const now = (await call<Mine>('demo', `mine?known=${version}`)).ok;
    expect(now.rows).toContainEqual(row);
    expect(now.version).not.toBe(version);
    await call('demo', 'mine/remove', { kind: 'watched', all: true });
    expect((await mine('demo')).version).toBe(version);
  });
  it('takes over the files of a device once, without touching what it has or bringing back what was deleted', async () => {
    await put('other', rating(ferry, 4), rating(kite, 4));
    await call('other', 'mine/remove', { kind: 'rating', ids: [kite] });
    const list: MineRow = { kind: 'list', id: 'a'.repeat(32), value: { kind: 'playlist', title: 'Old', items: [tide, orbit, tide] } };
    const old = { rows: [rating(ferry, 1), rating(kite, 1), rating(tide, 3), list, { kind: 'watched', id: tide, value: { played: true, at: '2999-01-01T00:00:00.000Z' } }], channels: [{ id: 'b'.repeat(32), title: 'Old one', seed: 3, items: [tide] }] };
    for (let i = 0; i < 2; i++) expect((await call('other', 'mine/add', old)).ok).toEqual({ left: 0 });
    expect((await rowsOf('other', 'rating')).toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([rating(ferry, 4), rating(tide, 3)].toSorted((a, b) => a.id.localeCompare(b.id)));
    expect(await rowsOf('other', 'list')).toEqual([list]);
    const [seen] = await rowsOf('other', 'watched');
    expect(seen?.kind === 'watched' && seen.value.at && seen.value.at < '2100').toBe(true);
    expect(await channel('other', 'b'.repeat(32))).toMatchObject({ shared: false, mayChange: true });
    await call('other', 'channels/remove', { id: 'b'.repeat(32) });
    await call('other', 'mine/add', old);
    expect(await channel('other', 'b'.repeat(32))).toBeUndefined();
    // Nor can a copy take over what another viewer made.
    const theirs = (await save('demo', { title: 'Mine', items: [orbit] })).ok.channel.id;
    await call('other', 'mine/add', { rows: [], channels: [{ id: theirs, title: 'Taken', seed: 1, items: [kite] }] });
    expect(await channel('demo', theirs)).toMatchObject({ channel: { title: 'Mine' } });
    expect(await channel('other', theirs)).toBeUndefined();
    await call('demo', 'channels/remove', { id: theirs });
  });

  it('keeps what a channel leaves out when an older app changes the channel', async () => {
    const draft = { title: 'Laughs', rules: { genres: ['Comedy'] } };
    const saved = await call<ServerChannel>('demo', 'channels/save-leaving-out', { channel: { seed: 1, ...draft, notGenres: ['Animation'] } });
    const made = saved.ok.channel;
    expect(made).toMatchObject({ notGenres: ['Animation'] });
    // An older app sends the channel without it, since it does not know it.
    expect((await save('demo', { id: made.id, ...draft, title: 'Giggles' })).ok.channel).toMatchObject({ title: 'Giggles', notGenres: ['Animation'] });
    expect((await channel('demo', made.id))?.channel).toMatchObject({ title: 'Giggles', notGenres: ['Animation'] });
    // Nobody takes it away but one that says so.
    expect((await save('demo', { id: made.id, ...draft, notGenres: [] })).ok.channel).toMatchObject({ notGenres: [] });
    expect((await save('demo', { id: made.id, ...draft })).ok.channel).toMatchObject({ notGenres: [] });
    expect((await save('demo', { ...draft, notGenres: ['x'.repeat(201)] })).status).toBe(400);
    await call('demo', 'channels/remove', { id: made.id });
  });
  it('keeps a channel of one\'s own private', async () => {
    const { ok: { channel: made } } = await save('demo', { title: 'Private', items: [orbit] });
    expect(await channel('demo', made.id)).toEqual({ channel: made, shared: false, mayChange: true });
    for (const who of ['other', 'child', 'admin']) {
      expect(await channel(who, made.id)).toBeUndefined();
      // The answer does not even say that it is there.
      expect(await save(who, { ...made, title: 'Mine now' })).toMatchObject({ status: 404, problem: 'That channel is not there any more' });
      expect((await call(who, 'channels/remove', { id: made.id })).status).toBe(404);
    }
    expect(await channel('demo', made.id)).toMatchObject({ channel: { title: 'Private' } });
  });
  it('lets only the maker and administrators change a channel for everyone', async () => {
    const made = (await save('child', { title: 'For all', items: [kite] }, true)).ok.channel;
    expect(await channel('child', made.id)).toMatchObject({ shared: true, mayChange: true });
    expect(await channel('demo', made.id)).toEqual({ channel: made, shared: true, mayChange: false });
    expect(JSON.stringify(await channel('demo', made.id))).not.toContain(CHILD_USER_ID);
    for (const who of ['demo', 'other']) {
      expect(await save(who, { ...made, title: 'Theirs' })).toMatchObject({ status: 403, problem: 'Only whoever made this channel, or an administrator, can change it' });
      expect((await save(who, made, false)).status).toBe(403);
      expect((await call(who, 'channels/remove', { id: made.id })).status).toBe(403);
    }
    expect(await channel('admin', made.id)).toMatchObject({ mayChange: true, channel: { title: 'For all' } });
    expect((await save('admin', { ...made, title: 'Tidied' })).status).toBe(200);
    // It is still the child's, and still for everyone, since nobody said otherwise.
    expect(await channel('child', made.id)).toMatchObject({ shared: true, mayChange: true, channel: { title: 'Tidied' } });
    expect((await call('admin', 'channels/remove', { id: made.id })).status).toBe(200);
    for (const who of ['child', 'demo', 'admin']) expect(await channel(who, made.id)).toBeUndefined();
    expect((await save('demo', made)).status).toBe(404);
    // Taken back.
    expect((await save('admin', { ...made, title: 'Back' })).status).toBe(200);
    expect(await channel('demo', made.id)).toMatchObject({ shared: true, mayChange: false, channel: { title: 'Back' } });
    expect((await save('child', made, false)).status).toBe(200);
    expect(await channel('demo', made.id)).toBeUndefined();
  });
  it('shows on a channel for everyone only titles that the viewer may see', async () => {
    const made = (await save('demo', { title: 'At sea', items: [ferry, kite], without: [tide, orbit], alike: true }, true)).ok.channel;
    expect(await channel('other', made.id)).toMatchObject({ channel: { items: [ferry, kite], without: [tide, orbit] } });
    expect(await channel('child', made.id)).toMatchObject({ channel: { items: [kite], without: [orbit] } });
    const text = JSON.stringify(await mine('child'));
    for (const hidden of [ferry, tide]) expect(text).not.toContain(hidden);
    const only = (await save('demo', { title: 'Nothing for children', items: [ferry] }, true)).ok.channel.id;
    expect(await channel('other', only)).toBeDefined();
    expect(await channel('child', only)).toBeUndefined();
    // Whoever changes it without seeing all of it does not take the rest off.
    mock.administrators.add(CHILD_USER_ID);
    const r = await fetch(`${mock.url}/Users/AuthenticateByName`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: MOCK_CHILD.username, Pw: MOCK_CHILD.password }),
    });
    tokens['child admin'] = ((await r.json()) as { AccessToken: string }).AccessToken;
    const answer = await save('child admin', { ...made, items: [orbit], without: [] });
    expect(answer.ok.channel.items).toEqual([orbit]);
    expect(JSON.stringify(answer)).not.toContain(ferry);
    expect(await channel('demo', made.id)).toMatchObject({ channel: { items: [orbit, ferry], without: [tide] } });
  });
  it('gives every viewer a place of their own on a channel', async () => {
    const made = (await save('demo', { title: 'Together', items: [orbit, kite] }, true)).ok.channel.id;
    const place = (round: number): MineRow => ({ kind: 'place', id: made, value: { round, done: [orbit], episodes: {} } });
    await put('demo', place(3));
    await put('child', place(1));
    expect((await rowsOf('demo', 'place'))[0]).toMatchObject({ value: { round: 3 } });
    expect((await rowsOf('child', 'place'))[0]).toMatchObject({ value: { round: 1 } });
    expect(await rowsOf('other', 'place')).toEqual([]);
  });

  it('says plainly what is too much, and refuses what makes no sense', async () => {
    const list = (title: string, count: number) => put('demo', { kind: 'list', id: 'c'.repeat(32), value: { kind: 'playlist', title, items: Array.from({ length: count }, () => orbit) } });
    expect(await list('Long', MOST.listTitles + 1)).toMatchObject({ status: 400, problem: 'A list can hold at most 10,000 titles' });
    expect(await list('x'.repeat(201), 1)).toMatchObject({ status: 400, problem: 'The name of a list can have at most 200 characters' });
    expect(await save('demo', { title: 'x'.repeat(101), items: [orbit] })).toMatchObject({ status: 400, problem: 'The name of a channel can have at most 100 characters' });
    expect(await save('demo', { title: 'Big', items: Array.from({ length: 2001 }, () => orbit) })).toMatchObject({ status: 400, problem: 'A channel can start from at most 2,000 titles' });
    for (const rows of [[], [{ kind: 'rating', id: orbit, value: { stars: 6 } }], [{ kind: 'rating', id: '../x', value: { stars: 1 } }], [{ kind: 'secret', id: orbit, value: {} }]]) {
      expect(await call('demo', 'mine/put', { rows })).toMatchObject({ status: 400, problem: 'That request is not in the expected form' });
    }
    expect((await call('demo', 'mine/remove', { kind: 'rating' })).status).toBe(400);
    expect((await save('demo', { title: 'Empty', items: [] })).status).toBe(400);
    const before = (await mine('demo')).channels.filter((c) => c.mayChange).length;
    for (let i = before; i < MOST.channels; i++) expect((await save('demo', { title: `C${i}`, items: [orbit] })).status).toBe(200);
    expect(await save('demo', { title: 'One more', items: [orbit] })).toMatchObject({ status: 409, problem: 'There is room for 200 channels, and no more' });
    // Those there are can still be changed, and others still make theirs.
    const [first] = (await mine('demo')).channels.filter((c) => c.mayChange);
    expect((await save('demo', { ...first?.channel, title: 'Changed' })).status).toBe(200);
    expect((await save('other', { title: 'Fine', items: [orbit] })).status).toBe(200);
    const lists = Array.from({ length: MOST.lists + 1 }, (_, i): MineRow => ({ kind: 'list', id: i.toString(16).padStart(32, '0'), value: { kind: 'playlist', title: 'L', items: [] } }));
    expect(await put('demo', ...lists)).toMatchObject({ status: 409, problem: 'There is room for 500 playlists and collections, and no more' });
    expect(await rowsOf('demo', 'list')).toEqual([]);
    expect((await call('other', 'mine/add', { rows: lists, channels: [] })).ok).toEqual({ left: 2 });
  });
});
