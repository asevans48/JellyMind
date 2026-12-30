/**
 * The server as its owner runs it: plain node, a settings file in a folder with a space, against the mock Jellyfin.
 *   node apps/server/test/smoke.ts [--task]
 * `--task` also installs it as a scheduled task of this Windows machine, and takes it away again.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOCK_API_KEY, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { checkFile } from '@jellymind/store-duckdb';

/** A free one each time, so that two copies of this test can run on one machine. */
const PORT = await new Promise<number>((found, failed) => {
  const probe = createServer().once('error', failed).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => found(port));
  });
});
const at = `http://127.0.0.1:${PORT}`;
const src = join(import.meta.dirname, '../src');
const folder = mkdtempSync(join(tmpdir(), 'jellymind smoke '));
const settings = join(folder, 'settings.env');
const secrets = join(folder, 'secrets.env');
const database = join(folder, 'jellymind.duckdb');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('JELLYMIND_')));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mock = await new MockJellyfin().start();

let server: { child: ChildProcess; exit: Promise<number | null>; said: () => string } | undefined;
const start = () => {
  const child = spawn(process.execPath, [join(src, 'main.ts'), '--settings', settings], { env });
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d: Buffer) => (said += d.toString()));
  return (server = { child, exit: new Promise((done) => child.once('exit', done)), said: () => said });
};
/** Asynchronous, so that the mock, which is in this process, can answer meanwhile. */
const manage = async (...args: string[]) => {
  const child = spawn(process.execPath, [join(src, 'manage.ts'), ...args, '--settings', settings], { env });
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d: Buffer) => (said += d.toString()));
  const code = await new Promise((done) => child.once('exit', done));
  assert.equal(code, 0, `manage ${args.join(' ')}: ${said}`);
  return said;
};
const until = async (what: string, f: () => boolean | Promise<boolean>, seconds = 60) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(200)) if (await f()) return;
  throw new Error(`Waited too long until ${what}\n${server?.said() ?? ''}`);
};
const healthy = () => fetch(`${at}/health`).then((r) => r.ok, () => false);
let token = '';
const call = async <T>(route: string, body?: unknown): Promise<T> => {
  const r = await fetch(`${at}/v1/${route}`, { headers: { Authorization: `Bearer ${token}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  const reply = (await r.json()) as { ok: T; problem?: string };
  assert.equal(r.status, 200, reply.problem);
  return reply.ok;
};
const title = mock.titles[0]?.Id ?? '';
const stars = async () => (await call<{ rows: { kind: string; value: { stars: number } }[] }>('mine')).rows.find((r) => r.kind === 'rating')?.value.stars;
const rate = (n: number) => call('mine/put', { rows: [{ kind: 'rating', id: title, value: { stars: n } }] });
const step = async (name: string, f: () => Promise<unknown>) => {
  await f();
  console.log(`ok    ${name}`);
};

try {
  await step('says what is missing, one line for each', async () => {
    await manage('setup');
    writeFileSync(settings, readFileSync(settings, 'utf8').replace(/^JELLYMIND_JELLYFIN_URL=.*$/m, 'JELLYMIND_JELLYFIN_URL='));
    const { status, stderr } = spawnSync(process.execPath, [join(src, 'main.ts'), '--settings', settings], { env, encoding: 'utf8' });
    assert.equal(status, 1);
    const lines = stderr.trim().split(/\r?\n/);
    for (const key of ['JELLYMIND_JELLYFIN_URL', 'JELLYMIND_JELLYFIN_API_KEY', 'JELLYMIND_JELLYFIN_USERNAME']) assert.equal(lines.filter((l) => l.includes(`${key} is missing`)).length, 1, stderr);
    assert.equal(lines.length, 3, stderr);
  });
  writeFileSync(settings, [`JELLYMIND_JELLYFIN_URL=${mock.url}`, 'JELLYMIND_SERVER_HOST=127.0.0.1', `JELLYMIND_SERVER_PORT=${PORT}`, 'JELLYMIND_COPY_EVERY_HOURS=0.001', 'JELLYMIND_COPIES_KEPT=2', ''].join('\r\n'));
  writeFileSync(secrets, [`JELLYMIND_JELLYFIN_API_KEY=${MOCK_API_KEY}`, `JELLYMIND_JELLYFIN_USERNAME=${MOCK_USER.username}`, ''].join('\r\n'));

  await step('starts, and tells an app where Jellyfin is', async () => {
    start();
    await until('it answers', healthy);
    assert.deepEqual(await (await fetch(`${at}/v1/jellyfin`)).json(), { ok: { address: mock.url, id: 'mock', name: 'Mock' } });
    const r = await fetch(`${mock.url}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: MOCK_USER.username, Pw: MOCK_USER.password }) });
    token = ((await r.json()) as { AccessToken: string }).AccessToken;
    await until('the library is read', async () => (await call<{ items: number }>('status')).items === mock.titles.length);
    const { usage } = await call<{ usage: { memory: number; database: number } }>('status');
    assert(usage.memory > 1e7 && usage.database > 1000);
    await rate(4);
  });
  await step('copies the database while it runs, and keeps the newest two', async () => {
    const names = () => (existsSync(join(folder, 'copies')) ? readdirSync(join(folder, 'copies')).toSorted() : []);
    await until('there are two', () => names().length >= 2);
    const [first] = names();
    await until('the oldest is gone', () => !names().includes(first ?? ''));
  });
  await step('stops when asked, with exit code 0', async () => {
    assert.match(await manage('stop'), /has stopped/);
    assert.equal(await server?.exit, 0, server?.said());
    await checkFile(database);
    assert(!existsSync(`${database}.wal`), 'the database was closed properly');
  });
  await step('loses nothing when it is cut off', async () => {
    start();
    await until('it answers', healthy);
    assert.equal(await stars(), 4);
    await rate(2);
    server?.child.kill('SIGKILL');
    await server?.exit;
    start();
    await until('it answers again', healthy);
    assert.equal(await stars(), 2);
  });
  if (process.platform !== 'win32') {
    await step('stops on Ctrl+C', async () => {
      server?.child.kill('SIGINT');
      assert.equal(await server?.exit, 0, server?.said());
    });
  } else await manage('stop');
  await step('goes back to a copy, and keeps what was there', async () => {
    // Without more copies being made meanwhile.
    writeFileSync(settings, `${readFileSync(settings, 'utf8')}JELLYMIND_COPIES_KEPT=0\r\n`);
    const oldest = readdirSync(join(folder, 'copies')).toSorted()[0] ?? '';
    assert.match(await manage('restore'), new RegExp(oldest));
    await manage('restore', oldest);
    assert.equal(readdirSync(folder).filter((n) => n.includes('before-restore') && n.endsWith('.duckdb')).length, 1);
    start();
    await until('it answers', healthy);
    assert.equal(await stars(), 4);
    await manage('stop');
    assert.equal(await server?.exit, 0);
  });
  if (process.argv.includes('--task')) {
    try {
      await step('starts as a scheduled task', async () => {
        console.log(await manage('install'));
        await until('it answers', healthy);
        assert.equal((JSON.parse(readFileSync(join(folder, 'running.json'), 'utf8')) as { service: boolean }).service, true);
        assert.equal(await stars(), 4);
      });
      await step('comes back within two minutes when it dies', async () => {
        const { pid } = JSON.parse(readFileSync(join(folder, 'running.json'), 'utf8')) as { pid: number };
        process.kill(pid, 'SIGKILL');
        await until('it is gone', async () => !(await healthy()));
        await until('it is back', healthy, 120);
      });
      await step('stops, stays stopped, and starts again', async () => {
        assert.match(await manage('stop'), /has stopped/);
        await checkFile(database);
        await wait(70_000);
        assert.equal(await healthy(), false);
        await manage('start');
      });
    } catch (e) {
      const log = join(folder, 'logs', 'server.log');
      console.log(existsSync(log) ? readFileSync(log, 'utf8') : 'There is no log');
      throw e;
    } finally {
      await step('is taken away again', () => manage('remove'));
    }
    assert.equal(await healthy(), false);
  }
  assert(mock.writes.every((w) => w.route === 'POST /Users/AuthenticateByName'), 'nothing was changed on Jellyfin');
} finally {
  server?.child.kill('SIGKILL');
  await server?.exit;
  await mock.stop();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
