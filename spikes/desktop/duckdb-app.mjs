// Runs inside the packaged app: full-text and vector search in a utility process, as Core will.
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ITEMS = 10_000;
const DIMS = 1024;

if (process.type === 'browser') {
  const { app, utilityProcess } = await import('electron');
  // Not awaited at the top level: Electron is only ready once this module has finished loading.
  void app.whenReady().then(() => {
    const child = utilityProcess.fork(fileURLToPath(import.meta.url), [app.isPackaged ? process.resourcesPath : ''], { stdio: 'inherit' });
    child.on('exit', (code) => app.exit(code));
  });
} else {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const resources = process.argv[2];
  const file = join(tmpdir(), `jellymind-spike-${process.pid}.duckdb`);
  const time = async (label, run, times = 1) => {
    const all = [];
    let out;
    for (let i = 0; i < times; i++) {
      const t = performance.now();
      out = await run();
      all.push(performance.now() - t);
    }
    console.log(label, `${all.toSorted((a, b) => a - b)[times >> 1].toFixed(1)} ms`);
    return out;
  };
  let failed = false;
  try {
    const db = await DuckDBInstance.create(file, {
      // Nothing is downloaded at run time; the extension ships with the app.
      autoinstall_known_extensions: 'false',
      autoload_known_extensions: 'false',
    });
    const c = await db.connect();
    const rows = async (sql) => (await c.runAndReadAll(sql)).getRowObjects();
    console.log('packaged', !!resources, 'duckdb', (await rows('SELECT version() v'))[0].v);
    const ext = join(resources, 'fts.duckdb_extension');
    if (!existsSync(ext)) throw new Error('the fts extension is not in the package');
    await c.run(`LOAD '${ext.replaceAll("'", "''")}'`);
    await time('fill', () => c.run(`CREATE TABLE items AS SELECT i AS id,
      'Title ' || i || ' ' || ['harbor','orbit','lantern','ferry','desert'][1 + i % 5] AS title,
      'A story about ' || ['a lighthouse','a lost probe','two sisters','a baker','a storm'][1 + (i // 5) % 5] AS overview,
      [((hash(i * 7919 + d) % 2000)::FLOAT / 1000 - 1) FOR d IN range(${DIMS})]::FLOAT[${DIMS}] AS v FROM range(${ITEMS}) t(i)`));
    await time('build full-text index', () => c.run(`PRAGMA create_fts_index('items', 'id', 'title', 'overview')`));
    const text = await time('full-text query, median of 20', () => rows(
      `SELECT * FROM (SELECT id, title, overview, fts_main_items.match_bm25(id, 'orbit probe') s FROM items) WHERE s IS NOT NULL ORDER BY s DESC LIMIT 10`), 20);
    console.log('  both words on top', text.length === 10 && text.every((r) => r.title.includes('orbit') && r.overview.includes('probe')));
    const near = await time(`vector scan of ${ITEMS} x ${DIMS}, median of 20`, () => rows(
      `SELECT id, array_cosine_similarity(v, (SELECT v FROM items WHERE id = 42)) s FROM items ORDER BY s DESC LIMIT 10`), 20);
    console.log('  nearest to itself', Number(near[0].id) === 42);
    c.closeSync();
    db.closeSync();
    const again = await (await DuckDBInstance.create(file)).connect();
    await again.run(`LOAD '${ext.replaceAll("'", "''")}'`);
    const kept = await again.runAndReadAll(`SELECT count(*) FROM (SELECT fts_main_items.match_bm25(id, 'orbit') s FROM items) WHERE s IS NOT NULL`);
    console.log('index survives reopening', Number(kept.getRows()[0][0]) === ITEMS / 5);
  } catch (e) {
    failed = true;
    console.log('FAILED', e.message);
  } finally {
    for (const f of [file, `${file}.wal`]) rmSync(f, { force: true });
  }
  process.exit(failed ? 1 : 0);
}
