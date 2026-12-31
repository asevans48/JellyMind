import { once } from 'node:events';
import { connect } from 'node:net';
import { FakeEmbedder, Gate } from '@jellymind/ai';
import { EMPTY_PLAN, loadConfig, type QueryPlan } from '@jellymind/contracts';
import type { IndexStatus } from '@jellymind/core';
import { MOCK_API_KEY, MOCK_CHILD, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StandIn } from '../../../packages/ai/test/stand-in.ts';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../src/run.ts';

let mock: MockJellyfin;
let ai: StandIn;
let server: Running;
const tokens: string[] = [];
const THINKING_MS = 1500;

beforeAll(async () => {
  mock = await new MockJellyfin().start();
  ai = await new StandIn({ takes: 8, ms: 5, reply: (body) => (body.includes('"name":"query_plan"') ? { ...EMPTY_PLAN, semanticQuery: 'thought about' } : { fits: [] }) }).start();
  const store = await PostgresStore.open({ db: await pglite() });
  server = await run({
    config: loadConfig({
      JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo',
      JELLYMIND_AI_BASE_URL: ai.url, JELLYMIND_LLM_MODEL: 'large', JELLYMIND_AI_MAX_PARALLEL: '2',
    }),
    host: '127.0.0.1', port: 0, file: ':memory:', vendor: '', builtIn: async () => new FakeEmbedder(), store,
    gate: new Gate({ places: store.places, state: store, waits: { question: 500 } }),
  });
  await server.synced;
  await server.core.embedded();
  for (const { username, password } of [MOCK_USER, MOCK_CHILD]) {
    const r = await fetch(`${mock.url}/Users/AuthenticateByName`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: username, Pw: password }),
    });
    tokens.push(((await r.json()) as { AccessToken: string }).AccessToken);
  }
  // Genres and names for the themes are asked for by themselves on Postgres, and would be counted among the questions.
  await vi.waitFor(() => expect(server.core.status().queues?.find((q) => q.job === 'llm')).toMatchObject({ running: 0, waiting: 0 }), { timeout: 20_000, interval: 50 });
  ai.options.ms = THINKING_MS;
}, 30_000);
afterAll(async () => {
  await mock.stop();
  ai.stop();
});

async function call<T>(who: number, route: string, body?: unknown): Promise<{ ok: T; ms: number }> {
  const from = performance.now();
  const r = await fetch(`${server.url}/v1/${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${tokens[who]}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(r.status).toBe(200);
  return { ok: ((await r.json()) as { ok: T }).ok, ms: performance.now() - from };
}

it('answers plain searches at once while the language model is full, and ends the wait for it', async () => {
  // Who they are is looked up once, and is not what is timed here.
  await Promise.all([call(0, 'status'), call(1, 'status')]);
  const questions = [0, 0, 0, 1].map((who, i) => call<QueryPlan | null>(who, 'plan', { text: `something slow and sad, number ${i}` }));
  await vi.waitFor(async () => {
    const { queues } = (await call<IndexStatus>(1, 'status')).ok;
    expect(queues).toContainEqual({ name: 'large', job: 'llm', limit: 2, how: 'set', running: 2, waiting: expect.any(Number) });
    expect(queues?.find((q) => q.job === 'llm')?.waiting).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(queues)).not.toContain('127.0.0.1');
  }, { timeout: 450, interval: 20 });
  const plain = await Promise.all(Array.from({ length: 12 }, (_, i) => [
    call(i % 2, 'read', { text: 'drama from the 2010s' }), call<{ meaning: boolean }>(i % 2, 'find', { plan: { ...EMPTY_PLAN, semanticQuery: 'a lighthouse at night' } }),
  ]).flat());
  expect(Math.max(...plain.map((p) => p.ms))).toBeLessThan(THINKING_MS * 0.7);
  expect(plain.filter((_, i) => i % 2).every((p) => (p.ok as { meaning: boolean }).meaning)).toBe(true);
  const answers = await Promise.all(questions);
  const without = answers.filter((a) => a.ok === null);
  // The two that got no turn are told so in time, and the app goes on with the plain reading.
  expect(without).toHaveLength(2);
  expect(Math.max(...without.map((a) => a.ms))).toBeLessThan(THINKING_MS);
  expect(answers.filter((a) => a.ok?.semanticQuery === 'thought about')).toHaveLength(2);
});
it('forgets a question when its viewer goes away', async () => {
  const waiting = () => server.core.status().queues?.find((q) => q.job === 'llm')?.waiting;
  const stop = new AbortController();
  const running = [0, 0].map((who) => call(who, 'plan', { text: 'something long and slow' }));
  await vi.waitFor(() => expect(server.core.status().queues?.find((q) => q.job === 'llm')?.running).toBe(2));
  const gone = fetch(`${server.url}/v1/plan`, { method: 'POST', headers: { Authorization: `Bearer ${tokens[1]}` }, body: JSON.stringify({ text: 'something else' }), signal: stop.signal });
  await vi.waitFor(() => expect(waiting()).toBeGreaterThanOrEqual(1));
  stop.abort();
  await expect(gone).rejects.toThrow();
  await vi.waitFor(() => expect(waiting()).toBe(0), { timeout: 300 });
  await Promise.all(running);
});
// Last, since the server is gone after it.
it('lets everything in flight end when it stops, without waiting for turns at the language model', async () => {
  const line = () => server.core.status().queues?.find((q) => q.job === 'llm');
  const questions = Array.from({ length: 6 }, (_, i) => call<QueryPlan | null>(i % 2, 'plan', { text: `one more thing, number ${i}` }));
  await vi.waitFor(() => expect(line()).toMatchObject({ running: 2, waiting: 4 }), { timeout: 450, interval: 10 });
  // A connection that was used before and is kept open, on which a request is sent just before the stop.
  const kept = connect(Number(new URL(server.url).port), '127.0.0.1').setEncoding('utf8');
  const ask = () => kept.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  ask();
  await once(kept, 'data');
  let late = '';
  kept.on('data', (d: string) => (late += d)).on('error', () => {});
  ask();
  const from = performance.now();
  const closed = server.close();
  // `call` fails on anything but an answer.
  const answers = await Promise.all(questions);
  await closed;
  expect(late).toContain('200 OK');
  expect(answers.filter((a) => a.ok?.semanticQuery === 'thought about')).toHaveLength(2);
  const without = answers.filter((a) => a.ok === null);
  expect(without).toHaveLength(4);
  // Sooner than the half second they would wait for a turn.
  expect(Math.max(...without.map((a) => a.ms))).toBeLessThan(450);
  expect(performance.now() - from).toBeLessThan(THINKING_MS * 2);
});
