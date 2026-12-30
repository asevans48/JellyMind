import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import type { StoredItem } from '@jellymind/store';
import { storeConformance } from '@jellymind/store/conformance';
import { describe, expect, it } from 'vitest';
import { checkFile, DuckDbStore, ftsExtensionIn } from '../src/index.ts';

const ftsExtension = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
// Fetched by `pnpm model`.
describe.skipIf(!existsSync(ftsExtension))('duckdb', () => {
  storeConformance('DuckDB', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'jellymind-duckdb-'));
    const path = join(folder, 'index.duckdb');
    return {
      open: () => DuckDbStore.open({ path, ftsExtension }),
      before: async () => {
        const db = await DuckDBInstance.create(path);
        const c = await db.connect();
        await c.run('DROP TABLE viewer_rows');
        await c.run('DROP TABLE channels');
        c.closeSync();
        db.closeSync();
      },
      clean: async () => rmSync(folder, { recursive: true, force: true }),
    };
  });

  it('writes what belongs to a viewer while the library is being written', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'jellymind-duckdb-'));
    const store = await DuckDbStore.open({ path: join(folder, 'index.duckdb'), ftsExtension });
    const record = (i: number): StoredItem => ({
      hash: 'h', text: `t${i}`, item: { id: `x${i}`, type: 'Movie', title: `Extra ${i}`, genres: [], tags: [], people: [], studios: [], overview: 'words '.repeat(50), collections: [] },
    });
    const at = { reading: true };
    const sync = store.upsert(Array.from({ length: 1000 }, (_, i) => record(i))).then(() => store.finish()).then(() => (at.reading = false));
    let during = 0;
    for (let i = 0; at.reading; i++) {
      await Promise.all(['ada', 'ben'].map((viewer) => store.viewers.put({ source: 's', viewer }, [{ kind: 'rating', id: `r${i}`, value: i }])));
      if (at.reading) during++;
    }
    await sync;
    expect(during).toBeGreaterThan(5);
    expect((await store.viewers.rows({ source: 's', viewer: 'ada' })).length).toBeGreaterThanOrEqual(during);
    expect(await store.lexical('extra', {}, 9999)).toHaveLength(1000);
    await store.close();
    rmSync(folder, { recursive: true, force: true });
  });

  const kept = { source: 's', viewer: 'ada' };
  const rating = { kind: 'rating', id: 'x', value: { stars: 4 } };
  const item = (i: number): StoredItem => ({
    hash: 'h', text: `t${i}`, item: { id: `x${i}`, type: 'Movie', title: `Extra ${i}`, genres: [], tags: [], people: [], studios: [], overview: 'words '.repeat(50), collections: [] },
  });
  const inFolder = async (f: (path: string) => Promise<void>) => {
    const folder = mkdtempSync(join(tmpdir(), "jellymind's duckdb "));
    try {
      await f(join(folder, 'index.duckdb'));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it('copies itself while it is written to, and the copy is of one moment', async () => inFolder(async (path) => {
    const store = await DuckDbStore.open({ path, ftsExtension });
    await store.upsert(Array.from({ length: 500 }, (_, i) => item(i)));
    await store.putVectors('f', [{ id: 'x1', text: 't1', vector: [1, 2] }]);
    await store.finish();
    const at = { copying: true };
    const copying = store.copyTo(`${path}.copy`).finally(() => (at.copying = false));
    await expect(store.copyTo(`${path}.other`)).rejects.toThrow('being made already');
    // Both rows of a pair are written at once, so a copy has both or neither.
    let n = 0;
    for (; at.copying; n++) await store.viewers.put(kept, [{ ...rating, id: `a${n}` }, { ...rating, id: `b${n}` }]);
    await copying;
    expect(n).toBeGreaterThan(0);
    expect(store.size()).toBeGreaterThan(1000);
    await store.close();
    await checkFile(`${path}.copy`);
    const copy = await DuckDbStore.open({ path: `${path}.copy`, ftsExtension });
    const ids = (await copy.viewers.rows(kept)).map((r) => r.id);
    expect(ids.filter((i) => i.startsWith('a')).map((i) => i.slice(1))).toEqual(ids.filter((i) => i.startsWith('b')).map((i) => i.slice(1)));
    expect(await copy.lexical('extra', {}, 9999)).toHaveLength(500);
    expect((await copy.vectors('f', ['Movie'])).get('x1')).toEqual([1, 2]);
    await copy.upsert([item(1)]);
    await copy.close();
  }));
  it('saves what a viewer does without waiting for the searches of others', async () => {
    const store = await DuckDbStore.open({ path: ':memory:', ftsExtension });
    await store.upsert(Array.from({ length: 2000 }, (_, i) => item(i)));
    await store.finish();
    const from = performance.now();
    const searches = Promise.all(Array.from({ length: 60 }, () => store.lexical('extra', {}, 1000))).then(() => performance.now() - from);
    await store.viewers.put(kept, [rating]);
    const saved = performance.now() - from;
    // Each search takes one of the few threads there are, so without a limit the write is done when they nearly all are.
    expect(saved).toBeLessThan((await searches) / 3);
    await store.close();
    // It compares two times, so a busy machine may take long over it without making it wrong.
  }, 30_000);
  it('leaves no half a copy when it is closed meanwhile', async () => inFolder(async (path) => {
    const store = await DuckDbStore.open({ path, ftsExtension });
    await store.upsert(Array.from({ length: 1500 }, (_, i) => item(i)));
    const copying = store.copyTo(`${path}.copy`).then(() => 'made', () => 'called off');
    await store.close();
    expect(existsSync(`${path}.copy`)).toBe((await copying) === 'made');
    expect(existsSync(`${path}.copy.part`)).toBe(false);
  }));

  it.each([
    ['of another shape', 'ALTER TABLE items ADD COLUMN extra VARCHAR'],
    ['without a column', 'ALTER TABLE items DROP COLUMN hash'],
    ['with vectors missing', 'DROP TABLE vectors_1'],
  ])('makes an index %s again in the same file, and keeps what belongs to viewers', async (_, sql) => inFolder(async (path) => {
    const store = await DuckDbStore.open({ path, ftsExtension });
    await store.upsert([item(1)]);
    await store.putVectors('f', [{ id: 'x1', text: 't1', vector: [1, 2] }]);
    await store.finish();
    await store.setState('themes', 'named');
    await store.viewers.put(kept, [rating]);
    await store.close();
    const db = await DuckDBInstance.create(path);
    const c = await db.connect();
    // Full text stands in the way of a change to its table.
    await c.run('DROP SCHEMA fts_main_items CASCADE');
    await c.run(sql);
    c.closeSync();
    db.closeSync();
    const said: string[] = [];
    const again = await DuckDbStore.open({ path, ftsExtension, log: (l) => said.push(l) });
    expect(said).toHaveLength(1);
    expect(await again.hashes()).toEqual(new Map());
    expect(await again.viewers.rows(kept)).toEqual([rating]);
    expect(await again.getState('themes')).toBe('named');
    await again.upsert([item(1)]);
    await again.putVectors('f', [{ id: 'x1', text: 't1', vector: [1, 2] }]);
    await again.finish();
    expect(await again.lexical('extra', {}, 9)).toHaveLength(1);
    await again.close();
    const third = await DuckDbStore.open({ path, ftsExtension, log: (l) => said.push(l) });
    expect(said).toHaveLength(1);
    await third.close();
  }));
});
