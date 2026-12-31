/**
 * Picks which tests to run from what changed, so that a batch of work is followed by the tests it can have broken.
 *   node scripts/pick-tests.ts [--run] [--all | --since <ref> | --files a b c] [--live] [--package] [--json]
 *   node scripts/pick-tests.ts --mark
 * What it knows by itself comes from the packages and their imports; the rest is in `pick-tests.rules.ts`.
 * When it cannot tell, it picks more and says why.
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { FILES, LIVE, NOT_UNDER_LOAD, PARTS, SECONDS, SURVEY } from './pick-tests.rules.ts';

const TESTED = 'refs/jellymind/tested';
const UPSTREAM = 'origin/main';
export const DESKTOP = 'apps/desktop';
const TV = 'apps/vega';
export const PROGRAMS = {
  start: 'apps/server/test/smoke.ts', load: 'apps/server/test/load/load.ts', several: 'apps/server/test/several.ts',
  parts: 'apps/desktop/test/e2e.ts', live: 'apps/desktop/test/live.ts', survey: 'apps/desktop/test/survey.ts',
  tv: 'apps/vega/test/device.ts',
} as const;
/** Those that run more than one server process. */
const SEVERAL = ['several', 'several under load'];
const DATABASE = 'JELLYMIND_TEST_DATABASE_URL';
const RULES_TEST = 'scripts/test/pick-tests.test.ts';
const PARTS_AT_ONCE = 2;
/** Nothing here takes near as long. What hangs must not keep the rest from running. */
const LONGEST_MS = 30 * 60_000;

// ---- What the repository looks like

export interface Package {
  /** Such as "packages/core". */
  dir: string;
  name: string;
  /** Packages that its own code uses. */
  uses: readonly string[];
  /** Packages that only its unit tests use. */
  tests: readonly string[];
}
export interface Facts {
  files: ReadonlySet<string>;
  packages: readonly Package[];
  /** Files that each file names, by a relative path. Also those it starts as a program. */
  refs: ReadonlyMap<string, readonly string[]>;
  /** Packages that each file names. */
  names: ReadonlyMap<string, readonly string[]>;
  parts: readonly string[];
  platform: string;
}

const isUnit = (f: string) => /\.test\.tsx?$/.test(f);
const inTests = (f: string) => /^(?:packages|apps)\/[^/]+\/test\//.test(f);
const isCode = (f: string) => /\.(?:ts|tsx|js|mjs)$/.test(f);

/** Everything that can be reached, with where it started. */
function reach(from: Iterable<string>, next: (x: string) => Iterable<string>): Set<string> {
  const seen = new Set(from);
  for (const x of seen) for (const y of next(x)) seen.add(y);
  return seen;
}

/** Works the facts out from file names and contents, so that tests can invent them. */
export function factsFrom(paths: readonly string[], read: (path: string) => string, platform: string): Facts {
  const files = new Set(paths);
  const dirs = new Map(paths.flatMap((f) => {
    const dir = /^((?:packages|apps)\/[^/]+)\/package\.json$/.exec(f)?.[1];
    return dir ? [[dir, JSON.parse(read(f)) as { name: string; dependencies?: object; devDependencies?: object }] as const] : [];
  }));
  const byName = new Map([...dirs].map(([dir, p]) => [p.name, dir]));
  const owner = (f: string) => [...dirs.keys()].find((d) => f.startsWith(`${d}/`));
  const refs = new Map<string, string[]>();
  const names = new Map<string, string[]>();
  for (const f of paths.filter((p) => owner(p) && isCode(p))) {
    // Any text in quotes that is the path of a file or the name of a package, imported or not: some are started as programs.
    const quoted = [...read(f).matchAll(/(['"`])([^'"`\s]+)\1/g)].map((m) => m[2] as string);
    refs.set(f, [...new Set(quoted.map((q) => posix.join(posix.dirname(f), q)).filter((p) => p !== f && files.has(p)))]);
    names.set(f, [...new Set(quoted.flatMap((q) => byName.get(q.split('/').slice(0, 2).join('/')) ?? []))]);
  }
  const packagesOf = (f: string) => [...(names.get(f) ?? []), ...(owner(f) ? [owner(f) as string] : [])];
  const declared = (list: object | undefined) => Object.keys(list ?? {}).flatMap((n) => byName.get(n) ?? []);
  const packages = [...dirs].map(([dir, p]): Package => {
    const own = [...refs.keys()].filter((f) => f.startsWith(`${dir}/`));
    const uses = new Set([...declared(p.dependencies), ...own.filter((f) => !inTests(f)).flatMap((f) => [...packagesOf(f), ...(refs.get(f) ?? []).flatMap(packagesOf)])]);
    const reached = reach(own.filter(isUnit), (f) => refs.get(f) ?? []);
    const tests = new Set([...declared(p.devDependencies), ...[...reached].flatMap(packagesOf)]);
    return { dir, name: p.name, uses: [...uses].filter((d) => d !== dir), tests: [...tests].filter((d) => d !== dir && !uses.has(d)) };
  });
  const list = /assert\(\[([^\]]+)\]\.includes\(part\)\)/.exec(files.has(PROGRAMS.parts) ? read(PROGRAMS.parts) : '')?.[1];
  const parts = [...(list ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] as string).filter((p) => p !== 'all');
  if (!parts.length) throw new Error(`The names of the end-to-end parts were not found in ${PROGRAMS.parts}`);
  return { files, packages, refs, names, parts, platform };
}

// ---- The choice

export interface Reason {
  file: string;
  why: string;
}
export interface Command {
  id: string;
  title: string;
  argv: string[];
  /** Roughly. Not known for what is run by hand. */
  seconds?: number;
  reasons: Reason[];
  /** The flag without which it is only listed. */
  by?: 'live' | 'package' | 'tv';
  needsBuild?: boolean;
  /** Something in the environment without which it is skipped, and said to be. */
  needs?: string;
}
export interface Choice {
  run: Command[];
  byHand: Command[];
  left: { title: string; why: string }[];
  /** Files that no rule covers. */
  gaps: { file: string; deleted: boolean }[];
  seconds: number;
  fullSeconds: number;
}

export function fits(pattern: string, file: string): boolean {
  if (pattern.startsWith('*')) return file.endsWith(pattern.slice(1));
  if (pattern.endsWith('*')) return file.startsWith(pattern.slice(0, -1));
  return pattern.endsWith('/') ? file.startsWith(pattern) : file === pattern;
}
const first = <R extends readonly [string, ...unknown[]]>(rows: readonly R[], file: string): R | undefined => rows.find(([p]) => fits(p, file));

/** Two at a time, and everything else one after another. */
function secondsOf(commands: readonly Command[]): number {
  const lanes = Array.from({ length: PARTS_AT_ONCE }, () => 0);
  let rest = 0;
  for (const c of commands) {
    if (c.id.startsWith('part ')) lanes[lanes.indexOf(Math.min(...lanes))]! += c.seconds ?? 0;
    else rest += c.seconds ?? 0;
  }
  return rest + Math.max(...lanes);
}

/** `forced` picks the full round, for the reason it gives. */
export function choose(changed: readonly string[], facts: Facts, forced?: string): Choice {
  const reasons = new Map<string, Reason[]>();
  /** Folders and files with unit tests, and why. */
  const units = new Map<string, Reason[]>();
  const add = (to: Map<string, Reason[]>, key: string, reason: Reason) => {
    const all = to.get(key) ?? [];
    if (!all.some((r) => r.file === reason.file)) to.set(key, [...all, reason]);
  };
  const byDir = new Map(facts.packages.map((p) => [p.dir, p]));
  const usesOf = (dirs: Iterable<string>) => reach(dirs, (d) => byDir.get(d)?.uses ?? []);
  const folderOf = (dir: string) => `${dir}/test/`;
  const tested = facts.packages.filter((p) => [...facts.files].some((f) => f.startsWith(folderOf(p.dir)) && isUnit(f))).map((p) => p.dir);
  const owner = (f: string) => facts.packages.find((p) => f.startsWith(`${p.dir}/`))?.dir;
  /** What a program is made of: the files it leads to, their packages, and what those use. */
  const madeOf = (program: string) => {
    const files = reach([program], (f) => facts.refs.get(f) ?? []);
    return usesOf([...files].flatMap((f) => [...(facts.names.get(f) ?? []), ...(owner(f) ? [owner(f) as string] : [])]));
  };
  const several = madeOf(PROGRAMS.several);
  const [start, load, parts, shipped, tv] = [madeOf(PROGRAMS.start), madeOf(PROGRAMS.load), madeOf(PROGRAMS.parts), usesOf([DESKTOP]), usesOf([TV])];
  const gaps: Choice['gaps'] = [];

  const code = (r: Reason) => ['types', 'lint'].forEach((id) => add(reasons, id, r));
  const installer = (r: Reason) => ['build', 'installer'].forEach((id) => add(reasons, id, r));
  const everything = (r: Reason) => {
    code(r);
    installer(r);
    for (const id of ['start', 'load', ...SEVERAL, 'live', 'survey', 'tv types', 'tv', ...facts.parts.map((p) => `part ${p}`)]) add(reasons, id, r);
    for (const dir of tested) add(units, folderOf(dir), r);
  };
  const gap = (file: string) => {
    gaps.push({ file, deleted: !facts.files.has(file) });
    everything({ file, why: 'no rule covers this file, so it may affect anything' });
  };

  /** A file in a test folder: whoever leads to it is affected, and nobody else. */
  const testFile = (file: string, dir: string) => {
    code({ file, why: 'code changed' });
    if (isUnit(file) && facts.files.has(file)) return add(units, file, { file, why: 'this test changed' });
    if (isUnit(file)) return tested.includes(dir) ? add(units, folderOf(dir), { file, why: 'a test beside these was taken away' }) : undefined;
    const programs = Object.entries(PROGRAMS).filter(([, program]) => reach([program], (f) => facts.refs.get(f) ?? []).has(file) || program === file);
    for (const [id] of programs) {
      const r = { file, why: 'part of this check' };
      if (id === 'parts') for (const p of facts.parts) add(reasons, `part ${p}`, r);
      else if (id === 'load') ['load', 'several under load'].forEach((x) => add(reasons, x, r));
      else add(reasons, id, r);
    }
    const users = [...facts.refs.keys()].filter((f) => isUnit(f) && reach([f], (x) => facts.refs.get(x) ?? []).has(file));
    for (const user of users) add(units, folderOf(owner(user) as string), { file, why: 'these tests use it' });
    if (facts.files.has(file)) {
      // Nothing leads to it that this script can see.
      if (!users.length && !programs.length) add(units, folderOf(dir), { file, why: 'it lies beside these tests' });
      return;
    }
    // Who led to a file that is gone can no longer be seen, so it is everybody who might have.
    const r = { file, why: 'it was taken away, and may have been used here' };
    for (const p of tested) if (usesOf([p, ...(byDir.get(p)?.tests ?? [])]).has(dir)) add(units, folderOf(p), r);
    if (parts.has(dir)) for (const p of facts.parts) add(reasons, `part ${p}`, r);
    if (start.has(dir)) add(reasons, 'start', r);
    if (load.has(dir)) add(reasons, 'load', r);
    if (several.has(dir)) SEVERAL.forEach((id) => add(reasons, id, r));
    if (dir === DESKTOP) ['live', 'survey'].forEach((id) => add(reasons, id, r));
    if (dir === TV) add(reasons, 'tv', r);
  };

  const source = (file: string, dir: string) => {
    const rule = first(PARTS, file);
    if (!rule) return gap(file);
    code({ file, why: 'code changed' });
    for (const p of facts.packages) {
      if (!tested.includes(p.dir)) continue;
      if (p.dir === dir) add(units, folderOf(p.dir), { file, why: 'its own tests' });
      else if (usesOf([p.dir]).has(dir)) add(units, folderOf(p.dir), { file, why: `built on ${dir}` });
      else if (usesOf(p.tests).has(dir)) add(units, folderOf(p.dir), { file, why: `its tests use ${dir}` });
    }
    const built = dir === 'apps/server' ? 'the server itself' : `the server or its test is built on ${dir}`;
    if (start.has(dir)) add(reasons, 'start', { file, why: built });
    if (load.has(dir) && !first(NOT_UNDER_LOAD, file)) add(reasons, 'load', { file, why: built });
    // Those keep their index in Postgres, so what the other load test cannot notice there counts here.
    if (several.has(dir) && (dir === 'packages/store-postgres' || !first(NOT_UNDER_LOAD, file))) SEVERAL.forEach((id) => add(reasons, id, { file, why: built }));
    if (tv.has(dir)) {
      const r = { file, why: dir === TV ? 'the Fire TV app itself' : `the Fire TV app is built on ${dir}` };
      ['tv types', 'tv'].forEach((id) => add(reasons, id, r));
    }
    if (shipped.has(dir)) installer({ file, why: 'part of the desktop app' });
    if (parts.has(dir) || shipped.has(dir)) for (const p of rule[1]) add(reasons, `part ${p}`, { file, why: rule[2] });
    const [live, survey] = [first(LIVE, file), first(SURVEY, file)];
    if (live) add(reasons, 'live', { file, why: live[1] });
    if (survey) add(reasons, 'survey', { file, why: survey[1] });
  };

  if (forced) everything({ file: '', why: forced });
  let documents = 0;
  for (const file of new Set(changed)) {
    const dir = owner(file);
    const rule = first(FILES, file);
    if (file.startsWith('scripts/test/') && isUnit(file)) {
      code({ file, why: 'code changed' });
      if (facts.files.has(file)) add(units, file, { file, why: 'this test changed' });
    } else if (rule) {
      const [, effect, why] = rule;
      const r = { file, why };
      if (effect === 'everything') everything(r);
      else if (effect === 'nothing') documents++;
      else {
        code(r);
        if (effect === 'build' || effect === 'installer') installer(r);
        if (effect === 'live') ['live', 'survey'].forEach((id) => add(reasons, id, r));
      }
    } else if (dir && file.startsWith(folderOf(dir))) testFile(file, dir);
    else if (dir) source(file, dir);
    else gap(file);
  }
  // It reads the whole repository, so anything may break it: a new package, part or screen without a rule.
  if (reasons.has('types') && facts.files.has(RULES_TEST)) add(units, RULES_TEST, { file: '', why: 'checks that the rules know everything in the repository' });

  const mac = facts.platform === 'darwin';
  const parted = facts.parts.filter((p) => p !== 'voice' || mac);
  if (parted.some((p) => reasons.has(`part ${p}`)) || reasons.has('live')) {
    const forParts = [...reasons].filter(([id]) => id === 'live' || id.startsWith('part ')).flatMap(([, r]) => r);
    for (const r of forParts) add(reasons, 'build', { file: r.file, why: 'the end-to-end parts and the live run drive what is built' });
  }
  const wide = tested.every((d) => units.has(folderOf(d)));
  // A folder makes its files superfluous.
  const paths = [...units.keys()].filter((p) => p.endsWith('/') || ![...units.keys()].some((d) => d.endsWith('/') && p.startsWith(d))).toSorted();
  const slowest = (dirs: readonly string[]) => dirs.reduce((s, p) => Math.max(s, SECONDS.tests[p.split('/').slice(0, 2).join('/')] ?? 3), 0) + 0.5 * dirs.length;
  const merged = paths.flatMap((p) => units.get(p) ?? []).filter((r, i, all) => all.findIndex((o) => o.file === r.file) === i);
  // The one that is always there says the least.
  if (paths.length) reasons.set('units', [...merged.filter((r) => r.file || forced), ...merged.filter((r) => !r.file && !forced)]);

  const names = paths.map((p) => p.replace(/\/test\/$/, ''));
  const every: Command[] = [
    { id: 'types', title: 'Type check', argv: ['npx', 'tsc', '--noEmit'], seconds: SECONDS.types },
    { id: 'tv types', title: 'Type check of the Fire TV app', argv: ['node', 'apps/vega/typecheck.ts'], seconds: SECONDS.tv },
    { id: 'lint', title: 'Lint', argv: ['npx', 'oxlint', '--deny-warnings'], seconds: SECONDS.lint },
    { id: 'units', title: wide ? 'Unit tests: all' : `Unit tests: ${names.join(', ')}`, argv: ['npx', 'vitest', 'run', ...(wide ? [] : paths)], seconds: slowest(paths) },
    { id: 'start', title: 'Server start test', argv: ['node', PROGRAMS.start], seconds: SECONDS.start },
    { id: 'load', title: 'Short load test', argv: ['node', PROGRAMS.load, '--short'], seconds: SECONDS.load },
    { id: 'several', title: 'Several server processes on one database', argv: ['node', PROGRAMS.several], seconds: SECONDS.several, needs: DATABASE },
    { id: 'several under load', title: 'Short load test with several processes', argv: ['node', PROGRAMS.load, '--short', '--processes', '2'], seconds: SECONDS.severalLoad, needs: DATABASE },
    { id: 'build', title: 'Desktop build', argv: ['node', 'apps/desktop/build.ts'], seconds: SECONDS.build },
    ...facts.parts.map((p) => ({ id: `part ${p}`, title: `End to end: ${p}`, argv: ['node', PROGRAMS.parts, p], seconds: SECONDS.part[p] ?? 90, needsBuild: true })),
    { id: 'live', title: 'The app on the real library, reading only', argv: ['scripts/with-env.sh', 'node', PROGRAMS.live], by: 'live' as const, needsBuild: true },
    { id: 'survey', title: 'Counting what a Fire TV needs, on the real library', argv: ['scripts/with-env.sh', 'node', PROGRAMS.survey], by: 'live' as const },
    { id: 'tv', title: "The Fire TV app on Amazon's virtual device", argv: ['node', PROGRAMS.tv], by: 'tv' as const },
    { id: 'installer', title: 'Installer', argv: ['node', 'apps/desktop/package.ts'], by: 'package' as const, needsBuild: true },
  ].map((c: Omit<Command, 'reasons'>) => ({ ...c, reasons: reasons.get(c.id) ?? [] }));
  const works = (c: Command) => c.id !== 'part voice' || mac;
  const chosen = every.filter((c) => c.reasons.length && works(c));
  const cheapest = (a: Command, b: Command) => Number(a.needsBuild ?? false) - Number(b.needsBuild ?? false) || (a.needsBuild ? 0 : Number(a.id === 'build') - Number(b.id === 'build')) || (a.seconds ?? 0) - (b.seconds ?? 0);
  const run = chosen.filter((c) => !c.by).toSorted(cheapest);

  const nothing = !changed.length && !forced ? 'nothing changed' : documents === new Set(changed).size && !forced ? 'only documents and files that no test reads changed' : undefined;
  const WHY: Record<string, string> = {
    start: 'nothing changed in the server, what it is built on or the mock Jellyfin', load: 'nothing changed that a server under load would notice',
    several: 'nothing changed that several servers on one database would notice', 'several under load': 'nothing changed that several servers on one database would notice',
    build: 'nothing changed in the desktop app or what is built into it',
    live: 'nothing changed in what is sent to Jellyfin', survey: 'nothing changed in what it counts', installer: 'nothing changed in what is shipped',
    'tv types': 'nothing changed in the Fire TV app or what it is built on', tv: 'nothing changed in the Fire TV app or what it is built on',
  };
  const left = every.filter((c) => !chosen.includes(c)).map((c) => ({
    title: c.id === 'units' ? 'Unit tests' : c.title,
    why: !works(c) ? 'only works on macOS' : nothing ?? WHY[c.id] ?? (c.id.startsWith('part ') ? 'its steps check nothing that changed' : 'no code changed'),
  }));
  const quiet = tested.filter((d) => !paths.some((p) => p.startsWith(`${d}/`)));
  if (paths.length && quiet.length) left.unshift({ title: `Unit tests: ${quiet.join(', ')}`, why: 'they use nothing that changed' });
  const full = [...every.filter((c) => c.id !== 'units' && !c.by && works(c)), { ...(every.find((c) => c.id === 'units') as Command), seconds: slowest([...tested, RULES_TEST]) }];
  return { run, byHand: chosen.filter((c) => c.by), left, gaps, seconds: secondsOf(run), fullSeconds: secondsOf(full.toSorted(cheapest)) };
}

// ---- Reading the repository

/** Without what a git hook sets, which would point at another repository. */
const git = (root: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  });
const lines = (out: string) => out.split('\0').filter(Boolean);
const commitOf = (root: string, ref: string): string | undefined => {
  try {
    return git(root, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).trim();
  } catch {
    return undefined;
  }
};

/** Tracked files and new ones, without the ignored, as they are in the working folder. */
export const filesIn = (root: string): string[] =>
  [...new Set(lines(git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')))].filter((f) => existsSync(join(root, f)));
export const factsOf = (root: string, platform: string = process.platform): Facts => factsFrom(filesIn(root), (f) => readFileSync(join(root, f), 'utf8'), platform);

export interface Changes {
  files: string[];
  against: string;
  /** Nothing to compare with, so everything counts as changed. */
  unknown?: string;
}
/** What differs between a state and the working folder. A file that moved counts where it was and where it is. */
export function changesIn(root: string, since?: string): Changes {
  const ref = since ?? [TESTED, UPSTREAM].find((r) => commitOf(root, r));
  if (!ref) return { files: [], against: 'nothing', unknown: `neither a tested state nor ${UPSTREAM} was found to compare with` };
  const commit = commitOf(root, ref);
  if (!commit) throw new Problem(`There is no commit called ${ref}`);
  const files = [
    ...lines(git(root, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', '-z', commit, '--')),
    ...lines(git(root, 'ls-files', '-z', '--others', '--exclude-standard')),
  ];
  return { files: [...new Set(files)].toSorted(), against: `${since ?? (ref === TESTED ? 'the last tested state' : `${UPSTREAM}, as nothing is marked as tested yet`)} (${commit.slice(0, 7)})` };
}

/** Records the current commit as tested. */
export function mark(root: string): string {
  if (git(root, 'status', '--porcelain', '--untracked-files=all').trim()) throw new Problem('There are uncommitted changes, and only a commit can be marked as tested. Commit first');
  const commit = commitOf(root, 'HEAD');
  if (!commit) throw new Problem('There is no commit to mark');
  git(root, 'update-ref', TESTED, commit);
  return commit;
}

// ---- Running

class Problem extends Error {}

export interface Result {
  title: string;
  /** Skipped is what this machine lacks something for. It is no failure, and no success either. */
  state: 'passed' | 'failed' | 'not run' | 'skipped';
  seconds: number;
}
const time = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
const SHOWN = 25;

/** One after another, and the parts two at a time. Carries on after a failure. */
export async function runAll(commands: readonly Command[], root: string, logs: string, say: (line: string) => void): Promise<Result[]> {
  mkdirSync(logs, { recursive: true });
  const results = new Map<Command, Result>();
  let unbuilt = false;
  const one = async (c: Command) => {
    if (c.needsBuild && unbuilt) {
      say(`not run   ${c.title}, as the build failed`);
      return void results.set(c, { title: c.title, state: 'not run', seconds: 0 });
    }
    if (c.needs && !process.env[c.needs]) {
      say(`skipped   ${c.title}, as ${c.needs} is not set`);
      return void results.set(c, { title: c.title, state: 'skipped', seconds: 0 });
    }
    const log = join(logs, `${c.id.replaceAll(/[^a-z-]+/g, '-')}.log`);
    const from = Date.now();
    say(`started   ${c.title}`);
    const out = openSync(log, 'w');
    const [command = '', ...args] = c.argv;
    const problem = await new Promise<string | undefined>((done) => {
      const child = spawn(command === 'node' ? process.execPath : command, args, {
        cwd: root, stdio: ['ignore', out, out], shell: process.platform === 'win32' && command === 'npx', ...(c.by ? {} : { timeout: LONGEST_MS }),
      });
      child.once('error', (e) => done(e.message));
      child.once('close', (code, signal) => done(code === 0 ? undefined : signal ? `stopped by ${signal}` : `ended with ${code}`));
    });
    closeSync(out);
    const seconds = (Date.now() - from) / 1000;
    if (c.id === 'build' && problem) unbuilt = true;
    results.set(c, { title: c.title, state: problem ? 'failed' : 'passed', seconds });
    say(`${problem ? 'FAILED ' : 'passed '}   ${c.title}, ${time(seconds)}${problem ? ` (${problem}). The end of ${relative(root, log)}:` : ''}`);
    if (problem) for (const l of readFileSync(log, 'utf8').trimEnd().split('\n').slice(-SHOWN)) say(`          ${l}`);
  };
  const isPart = (c: Command) => c.id.startsWith('part ');
  const parts = commands.filter(isPart);
  const wait = commands.filter((c) => !isPart(c) && c.by);
  for (const c of commands.filter((x) => !isPart(x) && !x.by)) await one(c);
  await Promise.all(Array.from({ length: PARTS_AT_ONCE }, async () => {
    for (let c = parts.shift(); c; c = parts.shift()) await one(c);
  }));
  for (const c of wait) await one(c);
  return commands.map((c) => results.get(c) as Result);
}

/** What `--run` starts. Those that are not for every machine need their flag as well. */
export const toRun = (choice: Choice, flags: { live?: boolean | undefined; package?: boolean | undefined; tv?: boolean | undefined }): Command[] => [...choice.run, ...choice.byHand.filter((c) => c.by && flags[c.by])];

// ---- Printing

const EXAMPLES = 2;
function because(c: Command): string {
  const shown = c.reasons.slice(0, EXAMPLES).map((r) => (r.file ? `${r.file}: ${r.why}` : r.why));
  const more = c.reasons.length - shown.length;
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].map((l) => `      ${l}`).join('\n');
}
const lineOf = (c: Command) => `  ${c.title}\n      $ ${c.argv.join(' ')}\n${because(c)}`;

export function describeChoice(choice: Choice, changed: number, against: string): string {
  const out = [`${changed} file${changed === 1 ? '' : 's'} ${against}.`];
  if (choice.gaps.length) out.push('', 'NO RULE COVERS THESE, so everything was picked. Add a line to scripts/pick-tests.rules.ts:', ...choice.gaps.map((g) => `  ${g.file}${g.deleted ? ' (not there now; a deleted file needs no line)' : ''}`));
  out.push('', ...(choice.run.length ? ['To run:', ...choice.run.map(lineOf)] : [`Nothing to run: ${choice.left[0]?.why ?? 'nothing changed'}.`]));
  if (choice.byHand.length) out.push('', 'To run by hand, as they are not for every machine:', ...choice.byHand.map((c) => `${lineOf(c)}\n      or add --${c.by} to --run`));
  if (choice.run.length && choice.left.length) {
    const byWhy = Map.groupBy(choice.left, (l) => l.why);
    out.push('', 'Left out:', ...[...byWhy].map(([why, all]) => `  ${all.map((l) => l.title).join('; ')}\n      ${why}`));
  }
  if (choice.run.length) out.push('', `About ${time(choice.seconds)}, against ${time(choice.fullSeconds)} for all of it. Neither counts what is run by hand.`);
  return out.join('\n');
}

const HELP = `node scripts/pick-tests.ts          what to run after the changes since the last tested state
  --run                 run it. The output goes to out/pick-tests/
  --all                 the full round, whatever changed
  --since <ref>         compare with this commit or branch instead
  --files a b c         as if these files had changed, and no others
  --live, --package, --tv
                        with --run: also the runs on the real library, the installer, or the Fire TV app on Amazon's
                        virtual device, when they were picked
  --json                the choice as data
  --mark                record the current commit as tested`;

async function main(root: string): Promise<number> {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
    run: { type: 'boolean' }, all: { type: 'boolean' }, since: { type: 'string' }, files: { type: 'boolean' }, live: { type: 'boolean' },
    package: { type: 'boolean' }, tv: { type: 'boolean' }, json: { type: 'boolean' }, mark: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (o.help) return console.log(HELP), 0;
  if (positionals.length && !o.files) throw new Problem(`Unknown: ${positionals.join(' ')}. Name files after --files`);
  if (o.files && !positionals.length) throw new Problem('Name at least one file after --files');
  if (Number(o.all ?? 0) + Number(o.files ?? 0) + Number(o.since !== undefined) > 1) throw new Problem('Use one of --all, --since and --files');
  if (o.json && o.run) throw new Problem('Use --json without --run');
  if ((o.live || o.package || o.tv) && !o.run) throw new Problem('--live, --package and --tv say what --run may start, so use them with it');
  if (o.mark) {
    if (Object.keys(o).length > 1) throw new Problem('Use --mark by itself');
    return console.log(`Marked ${mark(root).slice(0, 7)} as tested. From now on, changes are counted from there.`), 0;
  }
  const facts = factsOf(root);
  const named = () => positionals.flatMap((p) => {
    const file = relative(root, resolve(p)).split(sep).join('/');
    if (!file || file.startsWith('../') || isAbsolute(file)) throw new Problem(`${p} is not a file in this repository`);
    const path = join(root, file);
    return existsSync(path) && statSync(path).isDirectory() ? [...facts.files].filter((f) => f.startsWith(`${file}/`)) : [file];
  });
  const { files, against, unknown }: Changes = o.files ? { files: named(), against: 'named' } : changesIn(root, o.since);
  if (o.files && !files.length) throw new Problem('There are no files there');
  const choice = choose(files, facts, o.all ? 'asked for with --all' : unknown);
  if (o.json) return console.log(JSON.stringify({ against, changed: files, ...choice }, null, 2)), 0;
  console.log(describeChoice(choice, files.length, o.files ? against : `changed, compared with ${against}`));
  if (!o.run) return 0;
  const commands = toRun(choice, o);
  const waiting = choice.byHand.filter((c) => !commands.includes(c));
  console.log('');
  const results = await runAll(commands, root, join(root, 'out/pick-tests'), console.log);
  console.log(['', ...results.map((r) => `${r.state.padEnd(8)}  ${r.title}${r.state === 'not run' || r.state === 'skipped' ? '' : `, ${time(r.seconds)}`}`), ''].join('\n'));
  if (waiting.length) console.log(`Still to run by hand: ${waiting.map((c) => c.argv.join(' ')).join('; ')}`);
  const skipped = results.filter((r) => r.state === 'skipped').length;
  if (skipped) console.log(`${skipped} skipped, for want of a Postgres server with pgvector in ${DATABASE}. CI has one.`);
  if (results.some((r) => r.state !== 'passed' && r.state !== 'skipped')) return console.log('Not everything passed.'), 1;
  const passed = skipped ? 'The rest passed.' : 'All passed.';
  // A list or another start may leave out changes that nobody has tested.
  console.log(o.files || o.since !== undefined ? `${passed} This was for the changes you named, so do not --mark it: others since the last tested state may not have been tested.`
    : `${passed} ${waiting.length ? 'After those by hand, commit' : 'Commit'} what was tested, and then: node scripts/pick-tests.ts --mark`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(dirname(import.meta.dirname));
  } catch (e) {
    if (!(e instanceof Problem) && !(e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) throw e;
    console.error((e as Error).message);
    process.exitCode = 2;
  }
}
