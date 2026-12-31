import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changesIn, choose, describeChoice, factsFrom, factsOf, fits, mark, PROGRAMS, runAll, toRun, type Command, type Facts } from '../pick-tests.ts';
import { FILES, LIVE, NOT_UNDER_LOAD, PARTS, SURVEY } from '../pick-tests.rules.ts';

const root = join(import.meta.dirname, '../..');
const facts = factsOf(root, 'darwin');
const pick = (...files: string[]) => choose(files, facts);
const ids = (c: { run: Command[]; byHand: Command[] }) => [...c.run, ...c.byHand].map((x) => x.id).toSorted();
const partsIn = (c: { run: Command[] }) => c.run.filter((x) => x.id.startsWith('part ')).map((x) => x.id.slice(5)).toSorted();
/** What vitest is given. Empty for all of it. */
const units = (c: { run: Command[] }) => c.run.find((x) => x.id === 'units')?.argv.slice(3);
const EVERYTHING = ['build', 'installer', 'lint', 'live', 'load', 'several', 'several under load', ...facts.parts.map((p) => `part ${p}`), 'start', 'survey', 'tv', 'tv types', 'types', 'units'].toSorted();
const OWN = 'scripts/test/pick-tests.test.ts';

describe('the rules and the repository', () => {
  it('have a line for every file: a new package, folder or screen needs one in pick-tests.rules.ts', () => {
    const own = facts.packages.map((p) => `${p.dir}/`);
    const unknown = [...facts.files].filter((f) => !FILES.some(([p]) => fits(p, f)) && !f.startsWith('scripts/test/')
      && !(own.some((d) => f.startsWith(`${d}test/`)) || (own.some((d) => f.startsWith(d)) && PARTS.some(([p]) => fits(p, f)))));
    expect(unknown).toEqual([]);
  });
  it('know every package of the workspace', () => {
    const folders = [...readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8').matchAll(/^ {2}- (\S+)$/gm)].map((m) => m[1] ?? '');
    expect(folders.length).toBeGreaterThan(0);
    // The script looks for packages in these two. Others must be among the files that belong to none.
    // The Fire TV app is installed by itself, and is a package to the script all the same.
    for (const f of folders.filter((x) => !['packages/*', 'apps/*', "'!apps/vega'"].includes(x))) expect(FILES.some(([p]) => fits(p, `${f}/package.json`)), f).toBe(true);
    // The desktop app has a line for each file instead, as its files differ.
    for (const p of facts.packages) if (p.dir !== 'apps/desktop') expect(PARTS.some(([line]) => line === `${p.dir}/`), p.dir).toBe(true);
  });
  it('know every end-to-end part', () => {
    expect([...new Set(PARTS.flatMap(([, parts]) => parts))].toSorted()).toEqual([...facts.parts].toSorted());
  });
  it('have no line for something that is gone, or that a line above it hides', () => {
    for (const rows of [FILES, PARTS, NOT_UNDER_LOAD, LIVE, SURVEY]) {
      const patterns = rows.map(([p]) => p);
      expect(patterns.filter((p) => ![...facts.files].some((f) => fits(p, f) && patterns.find((q) => fits(q, f)) === p))).toEqual([]);
    }
    for (const program of Object.values(PROGRAMS)) expect(facts.files).toContain(program);
  });
  it('try every desktop file that calls Jellyfin on the real library', () => {
    const calls = [...facts.names].filter(([f, names]) => f.startsWith('apps/desktop/src/') && names.some((n) => ['packages/jellyfin', 'packages/sync'].includes(n))).map(([f]) => f);
    expect(calls.length).toBeGreaterThan(2);
    for (const f of calls) expect(LIVE.some(([p]) => fits(p, f)), f).toBe(true);
  });
  it('drive the server for each package that it is built on', () => {
    const server = pick('apps/server/src/run.ts');
    expect(partsIn(server)).toEqual(['remote']);
    for (const dir of facts.packages.find((p) => p.dir === 'apps/server')?.uses ?? []) expect(partsIn(pick(`${dir}/src/index.ts`)), dir).toContain('remote');
  });
});

describe('what is picked', () => {
  it('is nothing for no changes, and for documents', () => {
    for (const files of [[], ['docs/PLAN.md', 'README.md', 'docs/design/new.png', 'packages/core/notes.md']]) {
      const c = pick(...files);
      expect(ids(c)).toEqual([]);
      expect(c.gaps).toEqual([]);
      expect(describeChoice(c, files.length, '')).toContain('Nothing to run: ');
    }
  });
  it('is not nothing when a document changed together with something else', () => {
    expect(ids(pick('docs/PLAN.md', 'evals/search.ts'))).toEqual(['lint', 'types', 'units']);
  });
  it('is nearly everything for the contracts', () => {
    const c = pick('packages/contracts/src/query-plan.ts');
    expect(ids(c)).toEqual(EVERYTHING.filter((x) => x !== 'live' && x !== 'survey'));
    const given = units(c);
    // Its tests use nothing but the store.
    expect(given).not.toContain('packages/store-duckdb/test/');
    for (const dir of ['agents', 'ai', 'app-logic', 'contracts', 'core', 'jellyfin', 'jellyfin-mock']) expect(given).toContain(`packages/${dir}/test/`);
    for (const dir of ['desktop', 'server']) expect(given).toContain(`apps/${dir}/test/`);
  });
  it('leaves DuckDB and the other parts alone for the Postgres store', () => {
    const c = pick('packages/store-postgres/src/viewers.ts');
    expect(units(c)).toEqual(['apps/desktop/test/', 'apps/server/test/', 'apps/vega/test/', 'packages/store-postgres/test/', OWN]);
    expect(partsIn(c)).toEqual(['remote']);
    expect(ids(c)).toContain('start');
    expect(ids(c)).not.toContain('load');
    expect(ids(c)).toEqual(expect.arrayContaining(['several', 'several under load']));
  });
  it('follows what only the tests of a package use, declared or not', () => {
    // core's tests use DuckDB, and nothing built on core gets it that way.
    const c = units(pick('packages/store-duckdb/src/index.ts'));
    expect(c).toContain('packages/core/test/');
    expect(c).not.toContain('packages/agents/test/');
    // Imported by the tests of the Postgres store, whose package.json does not say so.
    expect(units(pick('packages/ai/src/fake.ts'))).toContain('packages/store-postgres/test/');
  });
  it('is the channels for the channels screen, and not the sign-in', () => {
    const c = pick('apps/desktop/src/renderer/channels.tsx');
    expect(partsIn(c)).toEqual(['channels', 'remote', 'screen-reader']);
    expect(units(c)).toEqual(['apps/desktop/test/', OWN]);
    expect(ids(c)).toEqual(['build', 'installer', 'lint', 'part channels', 'part remote', 'part screen-reader', 'types', 'units']);
  });
  it('is the checks of the Fire TV app for that app, and nothing of the desktop', () => {
    for (const f of ['apps/vega/src/logic/session.ts', 'apps/vega/src/views/home.tsx', 'apps/vega/manifest.toml', 'apps/vega/pnpm-lock.yaml']) {
      const c = pick(f);
      expect(ids(c), f).toEqual(['lint', 'tv', 'tv types', 'types', 'units']);
      expect(c.byHand.map((x) => x.by), f).toEqual(['tv']);
      expect(units(c), f).toEqual(['apps/vega/test/', OWN]);
    }
    // And they are among those of what it is built on.
    for (const f of ['packages/viewer/src/library.ts', 'packages/jellyfin/src/client.ts', 'packages/app-logic/src/library.ts']) expect(ids(pick(f)), f).toEqual(expect.arrayContaining(['tv', 'tv types']));
    expect(ids(pick('apps/desktop/src/renderer/pages.tsx'))).not.toContain('tv');
  });
  it('is every part for what feeds every screen', () => {
    for (const f of ['apps/desktop/src/renderer/style.css', 'apps/desktop/src/main/main.ts', 'packages/jellyfin-mock/src/server.ts']) expect(partsIn(pick(f)), f).toEqual([...facts.parts].toSorted());
  });
  it('does not ship or try on the real library what only the tests use', () => {
    const c = ids(pick('packages/jellyfin-mock/src/server.ts'));
    for (const id of ['start', 'load', 'build']) expect(c).toContain(id);
    for (const id of ['live', 'survey', 'installer']) expect(c).not.toContain(id);
  });
  it('is one file for a test, and only the code checks beside it', () => {
    const c = pick('packages/core/test/prompt.test.ts');
    expect(ids(c)).toEqual(['lint', 'types', 'units']);
    expect(units(c)).toEqual(['packages/core/test/prompt.test.ts', OWN]);
    // A folder already has it in it.
    expect(units(pick('packages/core/test/prompt.test.ts', 'packages/core/src/prompt.ts'))).not.toContain('packages/core/test/prompt.test.ts');
  });
  it('is whoever uses it for a file beside the tests, in other packages too', () => {
    const standIn = pick('packages/ai/test/stand-in.ts');
    expect(units(standIn)).toEqual(['apps/server/test/', 'packages/ai/test/', OWN]);
    // The Fire TV run starts the server the way the load test does.
    expect(ids(standIn)).toEqual(['lint', 'load', 'several', 'several under load', 'tv', 'types', 'units']);
    expect(units(pick('packages/store-postgres/test/pglite.ts'))).toEqual(['apps/desktop/test/', 'apps/server/test/', 'apps/vega/test/', 'packages/store-postgres/test/', OWN]);
    expect(ids(pick('apps/server/test/smoke.ts'))).toEqual(['lint', 'start', 'types', 'units']);
    expect(units(pick('apps/server/test/smoke.ts'))).toEqual([OWN]);
    expect(ids(pick('apps/server/test/load/viewer.ts'))).toEqual(['lint', 'load', 'several under load', 'types', 'units']);
    expect(ids(pick('apps/server/test/several.ts'))).toEqual(['lint', 'several', 'types', 'units']);
    expect(partsIn(pick('apps/desktop/test/e2e.ts'))).toEqual([...facts.parts].toSorted());
    expect(ids(pick('apps/desktop/test/live.ts'))).toEqual(['build', 'lint', 'live', 'types', 'units']);
    expect(ids(pick('apps/desktop/test/survey.ts'))).toEqual(['lint', 'survey', 'types', 'units']);
    expect(units(pick('apps/desktop/test/survey.ts'))).toContain('apps/desktop/test/');
  });
  it('is everything for what can affect everything', () => {
    for (const f of ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'vitest.config.ts', '.oxlintrc.json', '.github/workflows/ci.yml', 'scripts/pick-tests.ts', 'scripts/pick-tests.rules.ts']) {
      const c = pick(f);
      expect(ids(c), f).toEqual(EVERYTHING);
      expect(units(c)).toEqual([]);
      expect(c.gaps).toEqual([]);
    }
    expect(ids(choose([], facts, 'asked for'))).toEqual(EVERYTHING);
  });
  it('is everything for a file it does not know, which it names', () => {
    for (const f of ['tools/new.ts', 'odd.toml', 'packages/brand-new/src/index.ts', 'apps/desktop/src/renderer/new-screen.tsx', 'scripts/new.sh']) {
      const c = pick('docs/PLAN.md', f);
      expect(ids(c), f).toEqual(EVERYTHING);
      expect(c.gaps).toEqual([{ file: f, deleted: true }]);
      expect(describeChoice(c, 2, '')).toContain(`Add a line to scripts/pick-tests.rules.ts:\n  ${f}`);
    }
  });
  it('counts a deleted file as a change to where it was', () => {
    const without = (gone: string): Facts => ({ ...facts, files: new Set([...facts.files].filter((f) => f !== gone)), refs: new Map([...facts.refs].filter(([f]) => f !== gone).map(([f, all]) => [f, all.filter((x) => x !== gone)])) });
    const screen = 'apps/desktop/src/renderer/channels.tsx';
    expect(ids(choose([screen], without(screen)))).toEqual(ids(pick(screen)));
    // There is no such file to give to vitest any more.
    const test = 'packages/core/test/prompt.test.ts';
    expect(units(choose([test], without(test)))).toEqual(['packages/core/test/', OWN]);
    const helper = 'apps/desktop/test/app.ts';
    expect(partsIn(choose([helper], without(helper)))).toEqual([...facts.parts].toSorted());
    // The server's tests and the load test used it, which can no longer be seen.
    const standIn = choose(['packages/ai/test/stand-in.ts'], without('packages/ai/test/stand-in.ts'));
    expect(units(standIn)).toContain('apps/server/test/');
    expect(ids(standIn)).toContain('load');
  });
  it('gives a reason for every command, and for what is left out', () => {
    const c = pick('packages/jellyfin/src/policy.ts');
    for (const x of [...c.run, ...c.byHand]) expect(x.reasons[0]?.why, x.id).toBeTruthy();
    expect(c.left.every((l) => l.why)).toBe(true);
    expect(c.byHand.map((x) => x.argv.join(' '))).toEqual(['scripts/with-env.sh node apps/desktop/test/live.ts', 'scripts/with-env.sh node apps/desktop/test/survey.ts', 'node apps/vega/test/device.ts', 'node apps/desktop/package.ts']);
    const all = choose([], facts, 'asked for');
    expect(all.seconds).toBe(all.fullSeconds);
    expect(pick('apps/desktop/src/main/follow.ts').seconds).toBeLessThan(all.seconds);
  });
  it('puts the cheap ones first, and the build before what needs it', () => {
    const order = choose([], facts, 'asked for').run.map((c) => c.id);
    expect(order.slice(0, 2).toSorted()).toEqual(['lint', 'types']);
    expect(order.indexOf('build')).toBe(8);
    expect(order.slice(9).every((id) => id.startsWith('part '))).toBe(true);
  });
  it('leaves speaking out where it does not work, and says so', () => {
    const c = choose(['packages/ai/src/speech.ts'], { ...facts, platform: 'linux' });
    expect(partsIn(c)).toEqual([]);
    expect(c.left).toContainEqual({ title: 'End to end: voice', why: 'only works on macOS' });
  });
  it('is found in an invented repository as well', () => {
    const code: Record<string, string> = {
      'packages/a/package.json': '{"name":"@x/a"}', 'packages/a/src/index.ts': '', 'packages/a/test/a.test.ts': '',
      'packages/b/package.json': '{"name":"@x/b"}', 'packages/b/src/index.ts': "import { a } from '@x/a';", 'packages/b/test/b.test.ts': '',
      'apps/c/package.json': '{"name":"@x/c","dependencies":{"@x/b":"workspace:*"}}', 'apps/c/test/c.test.ts': "import '../../../packages/a/test/a.test.ts';",
      [PROGRAMS.parts]: "assert(['one', 'two', 'all'].includes(part));",
    };
    const f = factsFrom(Object.keys(code), (p) => code[p] ?? '', 'linux');
    expect(f.parts).toEqual(['one', 'two']);
    expect(f.packages).toEqual([
      { dir: 'packages/a', name: '@x/a', uses: [], tests: [] }, { dir: 'packages/b', name: '@x/b', uses: ['packages/a'], tests: [] },
      { dir: 'apps/c', name: '@x/c', uses: ['packages/b'], tests: ['packages/a'] },
    ]);
    expect(() => factsFrom([PROGRAMS.parts], () => '', 'linux')).toThrow('were not found');
  });
});

describe('what changed, by git', () => {
  let repo = '';
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'jellymind pick '));
    git('init', '-q', '-b', 'main');
    write('.gitignore', 'out/\n');
    for (const f of ['kept.ts', 'edited.ts', 'moved.ts', 'gone.ts', 'staged.ts']) write(f, `${f} is long enough to be recognised after moving\n`);
    git('add', '-A');
    git('commit', '-qm', 'one');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('says so when there is nothing to compare with, and refuses a name that is none', () => {
    expect(changesIn(repo).unknown).toContain('neither');
    expect(() => changesIn(repo, 'nowhere')).toThrow('no commit called nowhere');
    expect(() => changesIn(repo, '--all')).toThrow('no commit');
  });
  it('sees committed, staged, unstaged, new, deleted and moved files, and not the ignored', () => {
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(changesIn(repo)).toMatchObject({ files: [], against: expect.stringContaining('origin/main') });
    write('committed.ts', '');
    git('add', '-A');
    git('commit', '-qm', 'two');
    write('edited.ts', 'other');
    write('staged.ts', 'other');
    git('add', 'staged.ts');
    git('mv', 'moved.ts', 'here.ts');
    rmSync(join(repo, 'gone.ts'));
    write('new folder/ünique.ts', '');
    write('out/log', '');
    expect(changesIn(repo).files).toEqual(['committed.ts', 'edited.ts', 'gone.ts', 'here.ts', 'moved.ts', 'new folder/ünique.ts', 'staged.ts']);
    expect(changesIn(repo, 'HEAD').files).not.toContain('committed.ts');
  });
  it('marks a commit, counts from there, and refuses while something is not committed', () => {
    write('new.ts', '');
    expect(() => mark(repo)).toThrow('uncommitted');
    git('add', '-A');
    expect(() => mark(repo)).toThrow('uncommitted');
    git('commit', '-qm', 'two');
    expect(mark(repo)).toBe(git('rev-parse', 'HEAD'));
    expect(git('for-each-ref', '--format=%(refname)', 'refs/jellymind')).toBe('refs/jellymind/tested');
    expect(git('status', '--porcelain')).toBe('');
    expect(changesIn(repo)).toMatchObject({ files: [], against: expect.stringContaining('last tested') });
    renameSync(join(repo, 'new.ts'), join(repo, 'newer.ts'));
    expect(changesIn(repo).files).toEqual(['new.ts', 'newer.ts']);
  });
});

describe('running', () => {
  let logs = '';
  beforeEach(() => {
    logs = mkdtempSync(join(tmpdir(), 'jellymind pick '));
  });
  afterEach(() => rmSync(logs, { recursive: true, force: true }));
  const node = (id: string, script: string, more: Partial<Command> = {}): Command => ({ id, title: id, argv: ['node', '-e', script], reasons: [], ...more });

  it('starts what is run by hand only with its flag', async () => {
    const choice = pick('packages/jellyfin/src/policy.ts');
    const by = (flags: object) => toRun(choice, flags).filter((c) => c.by).map((c) => c.id);
    expect(by({})).toEqual([]);
    expect(by({ live: true })).toEqual(['live', 'survey']);
    expect(by({ package: true })).toEqual(['installer']);
    // Stand-ins: the real ones reach the owner's library.
    const standIns = toRun(choice, { live: true }).map((c) => node(c.id, `console.log('stand-in for ${c.id}')`, c.by ? { by: c.by } : {}));
    const results = await runAll(standIns, logs, logs, () => {});
    expect(results.every((r) => r.state === 'passed')).toBe(true);
    expect(readFileSync(join(logs, 'live.log'), 'utf8')).toBe('stand-in for live\n');
  });
  it('carries on after a failure, shows its last lines, and skips what needs a build that failed', async () => {
    const said: string[] = [];
    const results = await runAll([
      node('types', "for (let i = 0; i < 100; i++) console.log('line ' + i); process.exit(3)"), { ...node('lint', ''), argv: ['no-such-program'] },
      node('build', 'process.exit(1)'), node('part one', `require('fs').writeFileSync(${JSON.stringify(join(logs, 'ran'))}, '')`, { needsBuild: true }), node('units', ''),
    ], logs, logs, (l) => said.push(l));
    expect(results.map((r) => r.state)).toEqual(['failed', 'failed', 'failed', 'not run', 'passed']);
    expect(existsSync(join(logs, 'ran'))).toBe(false);
    expect(said.join('\n')).toContain('ended with 3');
    expect(said.join('\n')).toContain('line 99');
    expect(said.join('\n')).not.toContain('line 50');
  });
  it('says of what this machine lacks something for that it was skipped', async () => {
    const said: string[] = [];
    const results = await runAll([node('several', 'process.exit(1)', { needs: 'JELLYMIND_NOT_SET_ANYWHERE' }), node('units', '', { needs: 'PATH' })], logs, logs, (l) => said.push(l));
    expect(results.map((r) => r.state)).toEqual(['skipped', 'passed']);
    expect(said[0]).toBe('skipped   several, as JELLYMIND_NOT_SET_ANYWHERE is not set');
  });
  it('has two parts running at a time and never three', async () => {
    let now = 0;
    let most = 0;
    const parts = [1, 2, 3, 4].map((n) => node(`part ${n}`, 'setTimeout(() => {}, 150)'));
    const results = await runAll(parts, logs, logs, (l) => {
      now += l.startsWith('started') ? 1 : -1;
      most = Math.max(most, now);
    });
    expect(results.map((r) => r.state)).toEqual(['passed', 'passed', 'passed', 'passed']);
    expect(most).toBe(2);
  });
});
