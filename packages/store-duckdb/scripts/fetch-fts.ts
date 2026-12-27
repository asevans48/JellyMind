/**
 * Puts DuckDB's full-text extension for this machine into vendor/ when building. DuckDB checks its
 * signature. The app itself never downloads code: it ships with this file.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { ftsExtensionIn } from '../src/index.ts';

const target = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
if (!existsSync(target)) {
  const work = mkdtempSync(join(tmpdir(), 'jellymind-fts-'));
  try {
    const c = await (await DuckDBInstance.create(':memory:', { extension_directory: work })).connect();
    await c.run('INSTALL fts');
    const [row] = (await c.runAndReadAll(`SELECT install_path FROM duckdb_extensions() WHERE extension_name = 'fts'`)).getRows();
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(String(row?.[0]), target);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
console.log(`DuckDB's full-text extension is in vendor/`);
