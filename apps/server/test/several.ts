/**
 * Several server processes on one Postgres database, as somebody with many viewers runs them: a balancer in front of two
 * that answer, and others for the background work, against the mock Jellyfin.
 *   JELLYMIND_TEST_DATABASE_URL=postgres://... node apps/server/test/several.ts
 * It makes a database of its own on that server and drops it again. Without the address it says so and does nothing.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_PLAN } from '@jellymind/contracts';
import type { IndexStatus, PlanAnswer } from '@jellymind/core';
import { MOCK_API_KEY, MOCK_CHILD, MOCK_USER, MockJellyfin, USER_ID } from '@jellymind/jellyfin-mock';
import type { Role, ShiftStatus } from '../src/shift.ts';
import { DATABASE_KEY, ownDatabase } from './load/database.ts';
import { settingsFor } from './load/loopback.ts';
import { freePort, ServerProcess, wait } from './load/process.ts';
import { RoundRobin } from './load/round-robin.ts';

const server = process.env[DATABASE_KEY];
if (!server) {
  console.log(`SKIPPED: several processes need a Postgres server with pgvector. Name one in ${DATABASE_KEY}`);
  process.exit(0);
}
/** The README promises this. The lock runs out after 20 seconds at the latest, and is looked at every 2. */
const TAKEOVER_S = 25;

interface One { name: string; role: Role; at: string; process: ServerProcess }
const folder = mkdtempSync(join(tmpdir(), 'jellymind several '));
const mock = await new MockJellyfin({ tells: true }).start();
// So that the status says which process does the work.
mock.administrators.add(USER_ID);
const balancer = await new RoundRobin().start();
const database = await ownDatabase(server);
const all: One[] = [];

const until = async (what: string, f: () => boolean | Promise<boolean>, seconds: number, seen: () => unknown = () => ''): Promise<number> => {
  const from = performance.now();
  while (performance.now() - from < seconds * 1000) {
    if (await f()) return (performance.now() - from) / 1000;
    await wait(100);
  }
  throw new Error(`Waited ${seconds} s in vain until ${what}. Last seen: ${JSON.stringify(await seen())}`);
};
async function start(name: string, role: Role): Promise<One> {
  const port = await freePort();
  const mine = join(folder, name);
  mkdirSync(mine);
  const { settings, secrets } = settingsFor({ jellyfin: mock.url, port, apiKey: MOCK_API_KEY, username: MOCK_USER.username, copyEveryHours: 0, shared: { role, database: database.url } });
  writeFileSync(join(mine, 'settings.env'), settings);
  writeFileSync(join(mine, 'secrets.env'), secrets, { mode: 0o600 });
  const one: One = { name, role, at: `http://127.0.0.1:${port}`, process: new ServerProcess(mine, undefined) };
  all.push(one);
  await one.process.until(`${name} answers`, () => fetch(`${one.at}/health`).then((r) => r.ok, () => false), 60, 50);
  return one;
}

const signIn = async ({ username, password }: typeof MOCK_USER) => {
  const r = await fetch(`${mock.url}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: username, Pw: password }) });
  return ((await r.json()) as { AccessToken: string }).AccessToken;
};
const [token, child] = [await signIn(MOCK_USER), await signIn(MOCK_CHILD)];
const ask = async <T>(at: string, route: string, body?: unknown, as = token): Promise<T> => {
  const r = await fetch(`${at}/v1/${route}`, { headers: { Authorization: `Bearer ${as}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  assert.equal(r.status, 200, `${route} answered ${r.status}: ${text.slice(0, 300)}`);
  return (JSON.parse(text) as { ok: T }).ok;
};
type Status = IndexStatus & { process: ShiftStatus };
const status = (one: One) => ask<Status>(one.at, 'status');
const reads = (one: One) => one.process.log.match(/^Read \d+ titles/gm)?.length ?? 0;
const find = (at: string, words: string, as = token) => ask<PlanAnswer>(at, 'find', { plan: { ...EMPTY_PLAN, semanticQuery: words, lexicalQuery: words } }, as);
/** Title ids are looked for by name, as viewers do. */
const finds = async (at: string, words: string, id: string) => (await find(at, words)).titles.some((t) => t.id === id);
const rating = (id: string, stars: number) => ({ rows: [{ kind: 'rating', id, value: { stars } }] });
const starsAt = async (at: string, id: string) => (await ask<{ rows: { kind: string; id: string; value: { stars: number } }[] }>(at, 'mine')).rows.find((r) => r.kind === 'rating' && r.id === id)?.value.stars;
/** Who says that they do the background work. */
const working = async (...ones: One[]) => (await Promise.all(ones.map(async (o) => ((await status(o)).process.working ? [o.name] : [])))).flat();

const pattern = mock.titles.find((t) => t.Type === 'Movie');
assert(pattern);
let added = 0;
const NAMES = ['Quartz Umbrella', 'Velvet Tractor', 'Paper Submarine', 'Copper Giraffe'];
/** Adds a title, or takes the last one away, and says how long it took until both that answer know. */
async function change(apis: One[], how: 'add' | 'remove'): Promise<number> {
  // Whoever has just taken over connects while it reads. A change in that second is only noticed a quarter of an hour later.
  await until('one process, and no more, listens to Jellyfin', () => mock.listening === 1, 15, () => ({ listening: mock.listening }));
  if (how === 'add') added++;
  const [id, name] = [String(added).padStart(32, 'e'), NAMES[added - 1] ?? ''];
  if (how === 'add') mock.titles.push({ ...pattern!, Id: id, Name: name });
  else mock.titles.splice(mock.titles.findIndex((t) => t.Id === id), 1);
  mock.tell(how === 'add' ? { added: [id] } : { removed: [id] });
  const [there, items] = [how === 'add', mock.titles.length];
  return until(`"${name}" is ${there ? 'found' : 'gone'} everywhere`, async () => (await Promise.all(apis.map(async (a) => (await finds(a.at, name, id)) === there && (await status(a)).items === items))).every(Boolean), 45,
    async () => ({ expected: items, apis: await Promise.all(apis.map(async (a) => (await status(a)).items)), working: await working(...all.filter((o) => o.process.child.exitCode === null && !o.process.child.signalCode)) }));
}
const from = performance.now();
const step = async (name: string, f: () => Promise<string | void>) => {
  const more = await f();
  console.log(`ok    ${name}${more ? `: ${more}` : ''} (${Math.round((performance.now() - from) / 1000)} s)`);
};
const s = (n: number) => `${n.toFixed(1)} s`;
let failed = false;

try {
  const first = await start('worker-1', 'worker');
  let [a, b] = [] as unknown as [One, One];
  let second!: One;
  const [rated, other] = [mock.titles[0]?.Id ?? '', mock.titles[1]?.Id ?? ''];

  await step('one process reads the library, and nobody else does', async () => {
    await until('it is read and learned', async () => {
      const { items, usable, embedders } = await status(first);
      return items === mock.titles.length && usable && embedders.every((e) => e.done === items && !e.working);
    }, 90, () => status(first));
    const before = mock.requests.length;
    [a, b, second] = await Promise.all([start('api-1', 'api'), start('api-2', 'api'), start('worker-2', 'worker')]);
    for (const x of [a, b]) balancer.add(x.at);
    await wait(3000);
    const lists = mock.requests.slice(before).filter((r) => /Items|Folders|Views/.test(r.route)).map((r) => r.route);
    assert.deepEqual(lists, [], 'the others asked Jellyfin for titles');
    assert.deepEqual([first, second, a, b].map(reads), [1, 0, 0, 0]);
    assert.deepEqual(await working(first, second, a, b), ['worker-1']);
  });
  await step('says who does what', async () => {
    for (const x of [a, b]) {
      const { process: p } = await status(x);
      assert.equal(p.role, 'api');
      assert.match(p.worker?.name ?? '', new RegExp(`process ${first.process.child.pid}\\)`));
      assert.match(x.process.log, /The background work is done by/);
    }
    assert.match(first.process.log, /This process does the background work/);
    const r = await fetch(`${first.at}/v1/find`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' });
    assert.equal(r.status, 404, await r.text());
  });
  await step('both answer the same', async () => {
    const liked = mock.titles.slice(0, 3).map((t) => ({ id: t.Id, weight: 1 }));
    const questions: [string, unknown?][] = [
      ['read', { text: 'drama from the 2010s', lists: [] }], ...['night ferry', 'a passenger lost between harbours', 'mystery'].map((w): [string, unknown] => ['find', { plan: { ...EMPTY_PLAN, semanticQuery: w } }]),
      [`similar?id=${rated}`], ['home', { liked, disliked: [], exclude: [], seeds: liked.map((l) => l.id) }], ['mine'],
    ];
    for (const as of [token, child]) for (const [route, body] of questions) assert.deepEqual(await ask(a.at, route, body, as), await ask(b.at, route, body, as), route);
    // And whoever goes through the balancer reaches both.
    for (let i = 0; i < 6; i++) await ask(balancer.url, 'status');
    assert.deepEqual([a, b].map((x) => balancer.sent.get(x.at)), [3, 3]);
  });
  await step('a rating written through one is read through the other', async () => {
    for (let i = 1; i <= 20; i++) {
      await ask(balancer.url, 'mine/put', rating(rated, (i % 5) + 1));
      // Reading is a turn of its own, so this alternates by itself.
      assert.equal(await starsAt(balancer.url, rated), (i % 5) + 1);
      await ask(balancer.url, 'mine');
      if (i % 2) await ask(balancer.url, 'mine');
    }
  });
  await step('of two writes at once, both see the same one, and a later one wins', async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.all([ask(a.at, 'mine/put', rating(other, 1)), ask(b.at, 'mine/put', rating(other, 2)), ask(a.at, 'mine/put', rating(other, 3))]);
      const seen = [await starsAt(a.at, other), await starsAt(b.at, other)];
      assert.equal(seen[0], seen[1]);
      await ask([a, b][i % 2]!.at, 'mine/put', rating(other, 5));
      assert.deepEqual([await starsAt(a.at, other), await starsAt(b.at, other)], [5, 5]);
    }
  });
  await step('a change to the library reaches both', async () => `a new title after ${s(await change([a, b], 'add'))}, one that went after ${s(await change([a, b], 'remove'))}`);

  await step('when the one that does the work is killed, another takes over', async () => {
    first.process.child.kill('SIGKILL');
    await first.process.exit;
    let failures = 0;
    const over = new AbortController();
    // Whoever only answers is not disturbed.
    const using = (async () => {
      while (!over.signal.aborted) {
        await find(balancer.url, 'night ferry').catch(() => failures++);
        await wait(50);
      }
    })();
    const took = await until('another one works', () => /This process does the background work from now on/.test(second.process.log), TAKEOVER_S, () => second.process.log).finally(() => over.abort());
    await using;
    assert.equal(failures, 0, 'searches failed meanwhile');
    await until('it has read the library', () => reads(second) === 1, 30, () => second.process.log);
    const reached = await change([a, b], 'add');
    assert.deepEqual(await working(second, a, b), ['worker-2']);
    await until('the others say who it is', async () => (await status(a)).process.worker?.name.includes(`process ${second.process.child.pid})`) ?? false, 5, () => status(a));
    return `after ${s(took)}, and a new title after ${s(reached)}`;
  });
  if (process.platform !== 'win32') {
    await step('one that froze and wakes up again does not go on beside the next', async () => {
      const third = await start('worker-3', 'worker');
      second.process.child.kill('SIGSTOP');
      const took = await until('another one works', () => /from now on/.test(third.process.log), TAKEOVER_S, () => third.process.log);
      second.process.child.kill('SIGCONT');
      await until('it notices', () => /does not do the background work any more/.test(second.process.log), 5, () => second.process.log);
      assert.deepEqual(await working(second, third, a, b), ['worker-3']);
      const read = reads(second);
      await change([a, b], 'add');
      assert.equal(reads(second), read, 'the one that woke up still reads the library');
      return `after ${s(took)}`;
    });
    await step('the one that does the work gives it back when it is stopped', async () => {
      const third = all.at(-1) as One;
      const asked = performance.now();
      const ending = third.process.stop();
      await until('the one from before works again', () => /from now on/.test(second.process.log.split('any more').at(-1) ?? ''), 8, () => second.process.log);
      const took = (performance.now() - asked) / 1000;
      assert.equal(await ending, 0, third.process.log);
      await change([a, b], 'remove');
      return `after ${s(took)}`;
    });
  }
  await step('stopping one that answers loses nothing', async () => {
    const over = new AbortController();
    const problems: string[] = [];
    const ids = mock.titles.slice(0, 8).map((t) => t.Id);
    const last = new Map<string, number>();
    let asked = 0;
    const viewers = ids.map(async (id, i) => {
      for (let n = i; !over.signal.aborted; n++) {
        const stars = (n % 5) + 1;
        try {
          await ask(balancer.url, 'mine/put', rating(id, stars));
          last.set(id, stars);
          asked += 2;
          await find(balancer.url, 'a lighthouse at night');
        } catch (e) {
          problems.push((e as Error).message);
        }
      }
    });
    await wait(1500);
    balancer.takeOut(a.at);
    const code = await a.process.stop();
    await wait(1000);
    over.abort();
    await Promise.all(viewers);
    assert.deepEqual(problems, []);
    assert.equal(code, 0, a.process.log);
    for (const [id, stars] of last) assert.equal(await starsAt(b.at, id), stars);
    return `${asked} requests`;
  });
  await step('all of them stop properly, and Jellyfin was not changed', async () => {
    for (const x of all.filter((o) => o.process.child.exitCode === null && !o.process.child.signalCode)) assert.equal(await x.process.stop(), 0, `${x.name}: ${x.process.log}`);
    assert.deepEqual(mock.writes.filter((w) => w.route !== 'POST /Users/AuthenticateByName'), []);
  });
} catch (e) {
  failed = true;
  for (const x of all) console.log(`\n--- ${x.name} (${x.process.child.signalCode ?? x.process.child.exitCode ?? 'running'})\n${x.process.log.split('\n').slice(-12).join('\n')}`);
  console.log(`\nFAILED after ${Math.round((performance.now() - from) / 1000)} s: ${(e as Error).message}`);
} finally {
  await Promise.all(all.map((x) => x.process.end()));
  await balancer.stop();
  await mock.stop();
  await database.drop().catch((e: unknown) => console.log(`The test's own database could not be dropped: ${(e as Error).message}`));
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (failed) process.exitCode = 1;
