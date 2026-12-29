import { FakeEmbedder } from '@jellymind/ai';
import { EMPTY_PLAN, loadConfig, type QueryPlan } from '@jellymind/contracts';
import type { Found, Home, IndexStatus, PlanAnswer, Reading } from '@jellymind/core';
import { LIBRARY, MOCK_API_KEY, MOCK_CHILD, MOCK_USER, MockJellyfin, RESTRICTED, USER_ID, CHILD_USER_ID } from '@jellymind/jellyfin-mock';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../src/run.ts';
import { Viewers } from '../src/viewers.ts';

let mock: MockJellyfin;
let server: Running;
const tokens: Record<string, string> = {};
const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
const hidden = new Set(LIBRARY.filter((i) => RESTRICTED.has(i.SeriesId ?? i.Id)).map((i) => i.Id));

async function signIn({ username, password }: typeof MOCK_USER): Promise<string> {
  const r = await fetch(`${mock.url}/Users/AuthenticateByName`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: username, Pw: password }),
  });
  return ((await r.json()) as { AccessToken: string }).AccessToken;
}
beforeAll(async () => {
  mock = await new MockJellyfin().start();
  server = await run({
    config: loadConfig({ JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' }),
    host: '127.0.0.1', port: 0, file: ':memory:', vendor: '', builtIn: async () => new FakeEmbedder(), speech: async () => ({ name: 'fake', transcribe: async () => 'Place night fairy.' }), store: await PostgresStore.open({ db: await pglite() }),
  });
  await server.synced;
  await server.core.embedded();
  tokens['demo'] = await signIn(MOCK_USER);
  tokens['child'] = await signIn(MOCK_CHILD);
});
afterAll(async () => {
  await server.close();
  await mock.stop();
});

async function call(who: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${server.url}/v1/${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${tokens[who] ?? who}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, text: await r.text() };
}
const ok = async <T>(who: string, route: string, body?: unknown): Promise<T> => {
  const { status, text } = await call(who, route, body);
  expect(status, text).toBe(200);
  return (JSON.parse(text) as { ok: T }).ok;
};
const plan = (over: Partial<QueryPlan>, filters: Partial<QueryPlan['filters']> = {}): QueryPlan => ({ ...EMPTY_PLAN, ...over, filters: { ...EMPTY_PLAN.filters, ...filters } });
const taste = { liked: [{ id: id('The Long Orbit'), weight: 1 }, { id: id('Night Ferry'), weight: 1 }], disliked: [], exclude: [], seeds: [id('Night Ferry'), id('The Long Orbit')] };

it('indexes the whole library, and answers in full to somebody with no limits', async () => {
  expect(await ok<IndexStatus>('demo', 'status')).toMatchObject({ items: LIBRARY.length, usable: true });
  expect(await ok<Reading>('demo', 'read', { text: 'drama from the 2010s' })).toMatchObject({ plan: { filters: { genres: ['Drama'], yearFrom: 2010 } } });
  const found = await ok<PlanAnswer>('demo', 'find', { plan: plan({ lexicalQuery: 'night ferry' }) });
  expect(found.titles[0]?.id).toBe(id('Night Ferry'));
  expect(await ok<Found[]>('demo', `similar?id=${id('Night Ferry')}`)).not.toHaveLength(0);
});

describe('somebody with parental limits', () => {
  it('never gets a hidden id, whatever they ask', async () => {
    const asked = [
      plan({}), plan({}, { types: ['Episode'] }), plan({}, { genres: ['Mystery'] }), plan({}, { people: ['Ivo Harrow'] }), plan({ sort: 'rating' }),
      ...['night ferry', 'low tide', 'a passenger vanishes between two harbours', 'ranger old case', 'arrival', 'thriller'].flatMap((t) => [
        plan({ semanticQuery: t }), plan({ lexicalQuery: t }), plan({ intent: 'play', referenceTitle: t }), plan({ intent: 'similar_to', referenceTitle: t }),
      ]),
    ];
    let shown = 0;
    for (const p of asked) {
      const answer = await ok<PlanAnswer>('child', 'find', { plan: p });
      const ids = [...answer.titles, ...answer.episodes, ...(answer.reference ? [answer.reference] : [])].map((f) => f.id);
      shown += ids.length;
      expect(ids.filter((i) => hidden.has(i))).toEqual([]);
    }
    expect(shown).toBeGreaterThan(50);
    // Naming the ids does not help.
    expect((await ok<PlanAnswer>('child', 'find', { plan: plan({}), only: [...hidden] })).titles).toEqual([]);
  });
  it('gets no hidden similar titles or recommendations', async () => {
    expect(await ok<Found[]>('child', `similar?id=${id('Night Ferry')}`)).toEqual([]);
    expect(await ok('child', `standouts?id=${id('Night Ferry')}&atLeast=1`)).toBeNull();
    for (const i of LIBRARY.filter((x) => x.Type !== 'Episode' && !hidden.has(x.Id))) {
      expect((await ok<Found[]>('child', `standouts?id=${i.Id}&atLeast=0`)).filter((f) => hidden.has(f.id))).toEqual([]);
    }
    for (const i of LIBRARY.filter((x) => !hidden.has(x.Id))) {
      expect((await ok<Found[]>('child', `similar?id=${i.Id}&limit=50`)).filter((f) => hidden.has(f.id))).toEqual([]);
    }
    const everything = JSON.stringify(await ok<Home>('demo', 'home', taste));
    const theirs = JSON.stringify(await ok<Home>('child', 'home', { ...taste, liked: [taste.liked[0]] , seeds: [id('Night Ferry'), id('The Long Orbit')] }));
    expect([...hidden].some((h) => everything.includes(h))).toBe(true);
    expect([...hidden].filter((h) => theirs.includes(h))).toEqual([]);
  });
  it('sees added genres of their own titles only', async () => {
    const western = { [id('Second Sun')]: ['Western'] };
    expect(await ok('demo', 'genres')).toEqual({ ...western, [id('Copper Wire')]: ['Mystery'] });
    expect(await ok('child', 'genres')).toEqual(western);
  });
  it('cannot ask as somebody else', async () => {
    const { text } = await call('child', 'find', { plan: plan({ lexicalQuery: 'night ferry' }) }, { 'X-JellyMind-User': USER_ID });
    expect(text).not.toContain(id('Night Ferry'));
  });
  it('is limited behind an API key too', async () => {
    const as = async (user: string) => (await call(MOCK_API_KEY, 'find', { plan: plan({ lexicalQuery: 'night ferry' }) }, { 'X-JellyMind-User': user })).text;
    expect(await as(USER_ID)).toContain(id('Night Ferry'));
    expect(await as(CHILD_USER_ID)).not.toContain(id('Night Ferry'));
  });
});

it('hears, without naming what the caller may not see', async () => {
  const pcm = new Uint8Array(new Int16Array(16_000).map((_, i) => 9000 * Math.sin(i / 10)).buffer);
  const said = async (who: string) => {
    const r = await fetch(`${server.url}/v1/hear`, { method: 'POST', headers: { Authorization: `Bearer ${tokens[who]}` }, body: pcm });
    return ((await r.json()) as { ok: string }).ok;
  };
  expect(await said('demo')).toBe('play Night Ferry');
  expect(await said('child')).toBe('Place night fairy');
});

it('turns away everything else', async () => {
  expect((await fetch(`${server.url}/v1/status`)).status).toBe(401);
  expect((await call('not-a-token', 'status')).status).toBe(401);
  // An API key belongs to nobody, so it has to say whose view it wants.
  expect((await call(MOCK_API_KEY, 'status')).status).toBe(401);
  expect((await call('demo', 'nothing')).status).toBe(404);
  expect((await call('demo', 'find', { plan: { intent: 'x' } })).status).toBe(400);
  expect((await call('demo', 'similar?id=../../etc')).status).toBe(400);
  expect((await call('demo', `standouts?id=${id('Night Ferry')}`)).status).toBe(400);
  expect((await fetch(`${server.url}/v1/read`, { method: 'POST', headers: { Authorization: `Bearer ${tokens['demo']}` }, body: '{' })).status).toBe(400);
  expect((await call('demo', 'read', { text: 'x', lists: ['y'.repeat(5_000_000)] })).status).toBe(413);
  expect(await (await fetch(`${server.url}/health`)).json()).toEqual({ ok: true });
});
it('only reads from Jellyfin', () => {
  expect(mock.writes.map((w) => w.route)).toEqual(['POST /Users/AuthenticateByName', 'POST /Users/AuthenticateByName']);
});

it('asks Jellyfin again after a while, and sooner when refused or unanswered', async () => {
  let now = 0;
  let asked = 0;
  let mode: 'yes' | 'no' | 'down' = 'yes';
  const viewers = new Viewers(async () => {
    asked++;
    if (mode === 'down') throw new Error('down');
    return mode === 'yes' ? { userId: 'u', administrator: false, visible: new Set() } : undefined;
  }, () => now);
  await Promise.all([viewers.find('t', undefined), viewers.find('t', undefined)]);
  expect(asked).toBe(1);
  now += 6 * 60_000;
  mode = 'no';
  expect(await viewers.find('t', undefined)).toBeUndefined();
  now += 40_000;
  mode = 'down';
  await expect(viewers.find('t', undefined)).rejects.toThrow('down');
  mode = 'yes';
  expect(await viewers.find('t', undefined)).toBeDefined();
  expect(asked).toBe(4);
});
