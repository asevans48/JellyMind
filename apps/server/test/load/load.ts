/**
 * How many viewers the JellyMind server can take, as a number. Starts everything it talks to: the mock Jellyfin with an
 * invented library, a stand-in for the AI server, and the real server with a settings file and a database in a temporary folder.
 *   node apps/server/test/load/load.ts [options]     (README, "Check it")
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { IndexStatus } from '@jellymind/core';
import { assertMock, largeLibrary, manyUsers, MOCK_API_KEY, MOCK_USER, USER_ID } from '@jellymind/jellyfin-mock';
import type { Usage } from '../../src/usage.ts';
import { describe, failuresIn, percentile, Recorder, SEARCH, stepOf, timesOf, verdict, type Load, type Step } from './figures.ts';
import { DATABASE_KEY, ownDatabase } from './database.ts';
import { Group } from './group.ts';
import { settingsFor } from './loopback.ts';
import { freePort, ServerProcess, startService, wait, type Started } from './process.ts';
import { Viewer } from './viewer.ts';

const HELP = `node apps/server/test/load/load.ts
  --titles 2000            movies, shows and episodes in the invented library
  --steps 1,5,20,50        viewers at once, one step after another
  --seconds 60             how long each step lasts
  --think 5                seconds a viewer does nothing between two things, on average
  --seed 1                 the same library and the same viewers for the same number
  --ai-at-once 4           answers the stand-in AI server works on at a time
  --ai-tokens 95           length of an answer
  --ai-speed 87,59,50,42   tokens a second for each answer, with 1, 2, 3... of them running
  --small                  like a machine with four slower processors, as far as this one allows. Says what that means
  --short                  a small run of about a minute, for CI
  --processes <n>          this many processes that answer, behind a balancer, and one for the background work. They share a
                           database that is made and dropped again on the server in ${DATABASE_KEY}
  --slowest-search <ms>    fail when 95 of 100 plain searches of any step took longer than this. 3000 with --short
  --from <folder>          start with the database that an earlier run left with --keep
  --keep <folder>          leave the database there
  --json out/load.json     where the figures go
It takes no address: it only talks to what it starts itself.`;
const { values: o } = parseArgs({ options: {
  titles: { type: 'string' }, steps: { type: 'string' }, seconds: { type: 'string' }, think: { type: 'string' }, seed: { type: 'string', default: '1' },
  'ai-at-once': { type: 'string', default: '4' }, 'ai-tokens': { type: 'string', default: '95' }, 'ai-speed': { type: 'string', default: '87,59,50,42' },
  small: { type: 'boolean', default: false }, short: { type: 'boolean', default: false }, 'slowest-search': { type: 'string' }, processes: { type: 'string' },
  from: { type: 'string' }, keep: { type: 'string' }, json: { type: 'string', default: 'out/load.json' }, help: { type: 'boolean', default: false },
} });
if (o.help) {
  console.log(HELP);
  process.exit(0);
}
if (o.processes && !process.env[DATABASE_KEY]) {
  console.log(`SKIPPED: several processes need a Postgres server with pgvector. Name one in ${DATABASE_KEY}`);
  process.exit(0);
}
const numbers = (text: string): number[] => text.split(',').map((x) => {
  if (!(Number(x) > 0)) throw new Error(`${x} is not a number above 0`);
  return Number(x);
});
const number = (text: string): number => numbers(text)[0] as number;
const titles = number(o.titles ?? (o.short ? '120' : '2000'));
const steps = numbers(o.steps ?? (o.short ? '1,5' : '1,5,20,50'));
const seconds = number(o.seconds ?? (o.short ? '6' : '60'));
const think = number(o.think ?? (o.short ? '1' : '5')) * 1000;
const seed = number(o.seed);
const slowest = o['slowest-search'] ? number(o['slowest-search']) : o.short ? 3000 : undefined;
const perSecond = numbers(o['ai-speed']);
/** How many answer, when that is not one process alone. */
const several = o.processes ? number(o.processes) : undefined;
if (several !== undefined && (several < 2 || !Number.isInteger(several))) throw new Error('--processes takes a whole number from 2 on');
if (several && (o.from || o.keep)) throw new Error('--from and --keep are for a database in a file, which several processes cannot share');
/** For the parts that ask for a certain number of viewers. */
const SOME = 5;
const MANY = o.short ? 5 : 20;
const ASKERS = 12;
const people = Math.max(...steps, MANY, SOME + ASKERS);

/** How the server is held back with `--small`, and what that does and does not do. */
const small = !o.small ? undefined : process.platform === 'darwin' ? ['/usr/sbin/taskpolicy', '-b'] : process.platform === 'linux' ? ['taskset', '-c', '0-3'] : [];
const HELD = ['The server was told that it has four processors, so it ran one built-in model at a time, on three threads.',
  process.platform === 'darwin' ? 'The system ran it as background work, which keeps it off the fast processors and slows its disk access down. It could still use all of the slower ones.'
  : process.platform === 'linux' ? 'It could use four processors of this machine and no others, at their full speed.'
  : 'Nothing kept it off the other processors.',
  'Not held back: memory, how fast memory is, the threads DuckDB uses (4 in any case), and the instructions the processor knows. The mock, the stand-in and this test ran at full speed.'];

const folder = mkdtempSync(join(tmpdir(), 'jellymind load '));
const library = largeLibrary({ titles, seed });
const users = manyUsers(people, library.titles);
const started: Started[] = [];
let server: ServerProcess | Group | undefined;
let database: Awaited<ReturnType<typeof ownDatabase>> | undefined;
let at = '';
const say = (line: string) => console.log(line);
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** Sees everything, and is not one of the viewers. */
let watcher: Viewer;
type Status = IndexStatus & { usage: Usage };
const status = () => watcher.ask<Status>('status');

async function startServer(jellyfin: string, ai: string, copyEveryHours: number): Promise<number> {
  const write = (where: string, port: number, shared?: Parameters<typeof settingsFor>[0]['shared']) => {
    const { settings, secrets } = settingsFor({ jellyfin, ai, port, copyEveryHours, apiKey: MOCK_API_KEY, username: MOCK_USER.username, shared });
    writeFileSync(join(where, 'settings.env'), settings);
    writeFileSync(join(where, 'secrets.env'), secrets, { mode: 0o600 });
  };
  let now: ServerProcess | Group;
  if (several) {
    const { url } = (database ??= await ownDatabase(process.env[DATABASE_KEY] ?? ''));
    now = server = await Group.start(folder, several, small, (where, port, role) => write(where, port, { role, database: url }));
    at = now.url;
  } else {
    const port = await freePort();
    write(folder, port);
    at = `http://127.0.0.1:${port}`;
    now = server = new ServerProcess(folder, small);
  }
  await now.until('the server answers', () => fetch(`${at}/health`).then((r) => r.ok, () => false), 120, 50);
  watcher = await new Viewer(at, { id: USER_ID, ...MOCK_USER, hidden: new Set() }, library, 0, new Recorder()).signIn(jellyfin);
  return performance.now() - now.started;
}

interface Phase {
  viewers: Viewer[];
  recorder: Recorder;
  seconds: number;
  /** Runs beside them. */
  during?: ((over: AbortSignal) => Promise<unknown>) | undefined;
  /** Instead of the usual mix. */
  act?: ((v: Viewer, i: number) => Promise<unknown>) | undefined;
  think?: number;
  /** Everybody has opened the app before the clock starts, so that is not in the figures. */
  settled?: boolean;
}
/** Lets them loose for a while, then waits until everybody has their last answer. */
async function letLoose({ viewers, recorder, seconds: length, during, act, think: mean = think, settled = false }: Phase, name: string): Promise<Step> {
  const s = server as ServerProcess | Group;
  if (settled) {
    const before = new Recorder();
    for (const v of viewers) {
      v.recorder = before;
      await v.open();
    }
    if (before.failed.size) throw new Error(`Opening the app failed: ${[...before.failed.keys()].join(', ')}`);
  }
  await s.sample();
  s.peak = 0;
  const lateness: number[] = [];
  let due = performance.now() + 20;
  const clock = setInterval(() => {
    const now = performance.now();
    lateness.push(Math.max(0, now - due));
    due = now + 20;
  }, 20);
  const [before, bySystem, from] = [await status(), s.processor, performance.now()];
  await s.sample();
  const over = AbortSignal.timeout(length * 1000);
  const pause = (ms: number) => new Promise<void>((done) => {
    if (over.aborted) return done();
    const timer = setTimeout(end, ms);
    function end() {
      clearTimeout(timer);
      over.removeEventListener('abort', end);
      done();
    }
    over.addEventListener('abort', end);
  });
  await Promise.all([during?.(over), ...viewers.map(async (v, i) => {
    v.recorder = recorder;
    await pause(v.thinkFor(mean) - mean / 2);
    if (!act && !settled) await v.open();
    while (!over.aborted) {
      await (act ? act(v, i) : v.act());
      if (mean) await pause(v.thinkFor(mean));
    }
  })]);
  const after = await status();
  await s.sample();
  const took = (performance.now() - from) / 1000;
  clearInterval(clock);
  if (!act) await Promise.all(viewers.map((v) => v.verify()));
  const processorsBySystem = s.processor === undefined || bySystem === undefined ? undefined : round((s.processor - bySystem) / took, 2);
  const load: Load = {
    peakMemory: Math.max(s.peak, after.usage.memory), memory: after.usage.memory, heap: after.usage.heap,
    // Each of several processes only knows its own.
    processors: several ? processorsBySystem ?? 0 : round((after.usage.processor - before.usage.processor) / took, 2), processorsBySystem,
  };
  const late = lateness.toSorted((a, b) => a - b);
  const later = recorder.samples.filter((x) => x.kind === SEARCH && x.from > from + 10_000).map((x) => x.ms);
  return { ...stepOf(name, viewers.length, took, recorder, load, { p99: round(percentile(late, 0.99)), worst: round(late.at(-1) ?? 0) }), ...(act || settled ? {} : { searchLater: timesOf(later) }) };
}
let turn = 0;
/** The same people do something else in each step. */
const signedIn = (count: number, jellyfin: string, recorder: Recorder) => {
  const from = seed * 1_000_000 + turn++ * 1000;
  return Promise.all(users.slice(0, count).map((u, i) => new Viewer(at, u, library, from + i, recorder).signIn(jellyfin)));
};

/** The mock and the stand-in end with this process. The server would go on. */
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  server?.kill();
  rmSync(folder, { recursive: true, force: true });
  process.exit(130);
});

/** How viewers fared while a copy of the database was made. */
function sayCopies(t: ServerProcess | Group, recorder: Recorder, step: Step, again: number): void {
  const copies = t.lines.flatMap(({ at: end, text }) => {
    const [, took] = /^Copied the database .* in ([\d.]+) s$/.exec(text) ?? [];
    return took ? [{ from: end - Number(took) * 1000 - 100, to: end }] : [];
  });
  if (!copies.length) throw new Error(`No copy of the database was made\n${t.log}`);
  const { samples } = recorder;
  const during = samples.filter((x) => copies.some((c) => x.from < c.to && x.from + x.ms > c.from));
  const quick = (list: typeof samples) => timesOf(list.filter((x) => x.kind !== 'question to the language model').map((x) => x.ms));
  const copied = { copies: copies.length, longest: round(Math.max(...copies.map((c) => c.to - c.from - 100)) / 1000), during: quick(during), otherwise: quick(samples.filter((x) => !during.includes(x))), restart: round(again / 1000), step };
  report['copies'] = copied;
  say(`\n${copied.copies} copies, the longest ${copied.longest} s. What viewers did while one was made, without the language model: median ${copied.during.median} ms, 95% ${copied.during.p95} ms, worst ${copied.during.worst} ms (${copied.during.count} times). Otherwise: ${copied.otherwise.median}, ${copied.otherwise.p95} and ${copied.otherwise.worst} ms.`);
}

const all: Step[] = [];
const report: Record<string, unknown> = {};
let problem: unknown;
try {
  const jellyfin = await startService({ kind: 'jellyfin', titles, seed, users: people });
  started.push(jellyfin);
  const ai = await startService({ kind: 'ai', takes: number(o['ai-at-once']), tokens: number(o['ai-tokens']), perSecond });
  started.push(ai);
  await assertMock(jellyfin.url);
  if (o.from) cpSync(join(resolve(o.from), 'jellymind.duckdb'), join(folder, 'jellymind.duckdb'));
  const where = `${o.small ? 'part of ' : ''}this machine (${cpus()[0]?.model ?? 'unknown'}, ${availableParallelism()} processors, ${Math.round(totalmem() / 1024 ** 3)} GB)${several ? `, one process for the background work and ${several} that answer, on Postgres` : ''}`;
  report['machine'] = { where, platform: process.platform, node: process.version, heldBack: o.small ? HELD : undefined };
  report['options'] = { titles, steps, seconds, think: think / 1000, seed, processes: several, ai: { atOnce: number(o['ai-at-once']), tokens: number(o['ai-tokens']), perSecond } };
  say(`${titles} titles, ${where}`);
  if (o.small) say(HELD.join('\n'));

  // ---- The first index ----
  const answered = await startServer(jellyfin.url, ai.url, 0);
  const s = server as unknown as ServerProcess | Group;
  const since = () => round((performance.now() - s.started) / 1000);
  const hour = 3600;
  await s.until('the library is read', () => /^Read \d+ titles/m.test(s.log), hour);
  const read = since();
  await s.until('movies and shows are learned', async () => (await status()).usable, 12 * hour, 500);
  const usable = since();
  const learned = async () => (await status()).embedders.every((e) => e.done >= titles && !e.working);
  let whileLearning: Step | undefined;
  const recorderFor = async (count: number) => {
    const recorder = new Recorder();
    return { recorder, viewers: await signedIn(count, jellyfin.url, recorder) };
  };
  if (!(await learned())) {
    // Whether there is such a step or not, the viewers of the others are the same.
    const next = turn;
    turn = 500;
    whileLearning = await letLoose({ ...(await recorderFor(SOME)), seconds: Math.min(seconds, 60) }, `${SOME} viewers while episodes are still being learned`);
    say(describe(whileLearning));
    all.push(whileLearning);
    turn = next;
  }
  await s.until('episodes are learned', learned, 12 * hour, 1000);
  await s.until('the limit of the AI server is found out', async () => (await status()).queues?.some((q) => q.job === 'llm' && q.how === 'measured') ?? false, 180, 1000);
  const index = { answersAfter: round(answered / 1000), readAfter: read, usableAfter: usable, learnedAfter: since(), peakMemory: s.peak, status: await status() };
  report['index'] = index;
  say(`\nThe first index: answers after ${index.answersAfter} s, library read after ${read} s, movies and shows learned after ${usable} s, everything after ${index.learnedAfter} s${whileLearning ? ', viewers included' : ''}${o.from ? ' (started with a database)' : ''}.`);
  say(`The AI server was found to take ${index.status.queues?.find((q) => q.job === 'llm')?.limit} at a time, and the built-in models ${index.status.queues?.find((q) => q.job === 'built-in')?.limit}.`);

  // ---- More and more viewers ----
  const climbed: Step[] = [];
  for (const count of steps) {
    const step = await letLoose({ ...(await recorderFor(count)), seconds }, `${count} viewer${count === 1 ? '' : 's'}`);
    say(describe(step));
    climbed.push(step);
  }
  all.push(...climbed);
  report['steps'] = climbed;

  // ---- A plain search while the language model is full ----
  const searches = async (askers: number): Promise<{ step: Step; full: number }> => {
    const recorder = new Recorder();
    const viewers = await signedIn(SOME + askers, jellyfin.url, recorder);
    let [looks, full] = [0, 0];
    const step = await letLoose({
      recorder, viewers, seconds: Math.min(seconds, 30), think: 0, settled: true,
      act: async (v, i) => {
        if (i >= SOME) return v.question(false);
        // Long enough for the model to fill up first, and then as somebody who types one search after another.
        await wait(v.thinkFor(500));
        return v.search();
      },
      during: async (over) => {
        for (await wait(1000); !over.aborted; await wait(200)) {
          const llm = (await status()).queues?.find((q) => q.job === 'llm');
          looks++;
          // Of several processes each only sees its own part of what is running.
          if (llm && (several || llm.running >= llm.limit) && llm.waiting) full++;
        }
      },
    }, askers ? `${SOME} viewers searching while ${askers} others ask the language model without a pause` : `${SOME} viewers searching, and the language model idle`);
    return { step, full: looks ? round(full / looks, 2) : 0 };
  };
  const idle = await searches(0);
  const busy = await searches(ASKERS);
  for (const { step } of [idle, busy]) say(describe(step));
  all.push(idle.step, busy.step);
  report['languageModelFull'] = { idle: idle.step, full: busy.step, shareOfLooksAtWhichItWasFull: busy.full };
  const [a, b] = [idle.step.kinds[SEARCH], busy.step.kinds[SEARCH]];
  say(`\nA plain search while the language model is full: median ${b?.median} ms, 95% ${b?.p95} ms, worst ${b?.worst} ms. While it is idle: ${a?.median}, ${a?.p95} and ${a?.worst} ms. It was full, with others waiting, at ${Math.round(busy.full * 100)} of 100 looks.`);
  if (busy.full < 0.8) throw new Error('The language model was not kept full, so this says nothing');

  // ---- Copies of the database, and a stop, with viewers around ----
  if ((await s.stop()) !== 0) throw new Error(`The server did not stop properly\n${s.log}`);
  if (o.keep) {
    mkdirSync(resolve(o.keep), { recursive: true });
    cpSync(join(folder, 'jellymind.duckdb'), join(resolve(o.keep), 'jellymind.duckdb'));
  }
  const again = await startServer(jellyfin.url, ai.url, 3 / 3600);
  const t = server as unknown as ServerProcess | Group;
  const copying = await recorderFor(MANY);
  // Its first copy is made after as long as the time between two. Copies of Postgres are not JellyMind's to make.
  const withCopies = await letLoose({ ...copying, settled: true, seconds: Math.max(seconds, o.short ? 0 : 45) }, `${MANY} viewers ${several ? '' : 'while the database is copied again and again, '}after a restart that took ${round(again / 1000)} s`);
  say(describe(withCopies));
  all.push(withCopies);
  if (!several) sayCopies(t, copying.recorder, withCopies, again);

  const recorder = new Recorder();
  for (const v of copying.viewers) v.recorder = recorder;
  // Without a pause, so that plenty is in flight, questions waiting for their turn included.
  const inFlight = { count: 0 };
  const loops = copying.viewers.map(async (v, i) => {
    while (recorder.closedAt === undefined) {
      inFlight.count++;
      await (i % 3 ? v.act() : v.question());
      inFlight.count--;
      await wait(20);
    }
  });
  await wait(o.short ? 2000 : 5000);
  const caught = inFlight.count;
  const asked = performance.now();
  let code: number | null;
  let stopTook: number;
  if (t instanceof Group) {
    // The others go on, so nobody should notice.
    code = await t.stopOne();
    stopTook = round((performance.now() - asked) / 1000);
    await wait(1000);
    recorder.closedAt = performance.now();
    await Promise.all(loops);
  } else {
    recorder.closedAt = asked;
    const ending = t.stop();
    await Promise.all(loops);
    code = await ending;
    stopTook = round((performance.now() - asked) / 1000);
  }
  const cut = [...recorder.failed.values()].reduce((x, y) => x + y, 0);
  say(`\nStopped ${several ? 'one of those that answer, ' : ''}with ${caught} viewers waiting for something: exit code ${code} after ${stopTook} s, ${cut} requests cut off, ${recorder.tooLate} that came after it was told to stop and found nobody, ${recorder.unanswered} questions left to the plain reading.`);
  for (const [k, n] of recorder.failed) say(`FAILED ${n} times: ${k}`);
  if (!several) await startServer(jellyfin.url, ai.url, 0);
  // The same people with the same sign-in, at the new address.
  const checking = new Recorder();
  for (const v of copying.viewers) {
    v.recorder = checking;
    v.moveTo(at);
  }
  await Promise.all(copying.viewers.map((v) => v.verify()));
  const last = server as unknown as ServerProcess | Group;
  const lost = checking.lost + [...checking.failed.values()].reduce((x, y) => x + y, 0);
  say(`${several ? 'From the rest' : 'After starting again'}, ${lost} confirmed changes were missing.`);
  report['stop'] = { waiting: caught, code, seconds: stopTook, cutOff: cut, cameLater: recorder.tooLate, lost, failed: Object.fromEntries(recorder.failed) };
  if ((await last.stop()) !== 0) throw new Error(`The server did not stop properly\n${last.log}`);

  const trouble = [...new Set([s, t, last])].flatMap((p) => p.lines.filter((l) => /failed|could not/i.test(l.text)).map((l) => l.text));
  for (const line of new Set(trouble)) say(`The server's log: ${line} (${trouble.filter((x) => x === line).length} times)`);
  const { writes, requests } = await jellyfin.ask<{ writes: number; requests: number }>();
  report['jellyfin'] = { writes, requests };
  report['log'] = trouble;
  const said = verdict(climbed, where);
  report['verdict'] = said;
  say(`\n${said}`);
  const slow = slowest === undefined ? [] : all.filter((x) => (x.kinds[SEARCH]?.p95 ?? 0) > slowest).map((x) => `${x.name}: 95% of plain searches took up to ${x.kinds[SEARCH]?.p95} ms, and ${slowest} is allowed`);
  const wrong = [
    ...all.filter((x) => failuresIn(x)).map((x) => `${x.name}: ${failuresIn(x)} failed`), ...slow, ...(code === 0 ? [] : [`Stopping ended with ${code}`]), ...(cut ? [`${cut} requests were cut off by stopping`] : []),
    ...(lost ? [`${lost} confirmed changes were lost`] : []), ...(writes ? [`${writes} requests could have changed Jellyfin`] : []),
  ];
  report['wrong'] = wrong;
  if (wrong.length) {
    for (const w of wrong) say(`NOT OK: ${w}`);
    process.exitCode = 1;
  }
} catch (e) {
  problem = e;
} finally {
  await server?.end();
  await database?.drop().catch((e: unknown) => say(`The test's own database could not be dropped: ${(e as Error).message}`));
  await Promise.all(started.map((x) => x.stop()));
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  mkdirSync(dirname(resolve(o.json)), { recursive: true });
  writeFileSync(o.json, `${JSON.stringify({ ...report, phases: all }, undefined, 2)}\n`);
  say(`The figures are in ${resolve(o.json)}`);
}
if (problem) {
  console.error((problem as Error).message);
  process.exitCode = 1;
}
