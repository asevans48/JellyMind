/** Package duckdb-app.mjs with Electron, then run the packaged app. Run: node spikes/desktop/duckdb-package.ts */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { packager } from '@electron/packager';

const here = import.meta.dirname;
const work = mkdtempSync(join(tmpdir(), 'jellymind-package-'));
try {
  // Fetched once at build time, then shipped. The app itself never downloads code.
  const c = await (await DuckDBInstance.create(':memory:', { extension_directory: join(work, 'ext') })).connect();
  await c.run('INSTALL fts');
  const [[extension]] = (await c.runAndReadAll(`SELECT install_path FROM duckdb_extensions() WHERE extension_name = 'fts'`)).getRows() as [[string]];

  // pnpm's node_modules is made of links, so copy the real packages into a plain tree.
  const app = join(work, 'app');
  mkdirSync(join(app, 'node_modules/@duckdb'), { recursive: true });
  const copy = (name: string, from: string): string => {
    const dir = realpathSync(join(from, 'node_modules', name));
    cpSync(dir, join(app, 'node_modules', name), { recursive: true, dereference: true, filter: (f) => !f.slice(dir.length).includes('node_modules') });
    return dirname(dirname(dirname(dir)));
  };
  const store = copy('@duckdb/node-api', here);
  const inner = copy('@duckdb/node-bindings', store);
  copy(`@duckdb/node-bindings-${process.platform}-${process.arch}`, inner);
  cpSync(join(here, 'duckdb-app.mjs'), join(app, 'main.mjs'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'jellymind-spike', version: '0.0.0', main: 'main.mjs' }));

  const electronVersion = (createRequire(import.meta.url)('electron/package.json') as { version: string }).version;
  const [out] = await packager({
    dir: app, out: join(work, 'out'), electronVersion, name: 'JellyMindSpike', prune: false, quiet: true,
    asar: { unpack: '**/*.{node,dylib,so,dll}' }, extraResource: [extension],
  });
  const binary = process.platform === 'darwin' ? 'JellyMindSpike.app/Contents/MacOS/JellyMindSpike' : 'JellyMindSpike';
  // No shell, no inherited settings: the packaged app must stand on its own.
  const run = spawnSync(join(out!, binary), { stdio: 'inherit', timeout: 50_000, env: { HOME: process.env['HOME'], TMPDIR: tmpdir() } });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
