import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import type { StoredItem } from '@jellymind/store';
import { storeConformance } from '@jellymind/store/conformance';
import { describe, expect, it } from 'vitest';
import { DuckDbStore, ftsExtensionIn } from '../src/index.ts';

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
});
