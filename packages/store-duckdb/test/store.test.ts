import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeConformance } from '@jellymind/store/conformance';
import { describe } from 'vitest';
import { DuckDbStore, ftsExtensionIn } from '../src/index.ts';

const ftsExtension = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
// Fetched by `pnpm model`.
describe.skipIf(!existsSync(ftsExtension))('duckdb', () => {
  storeConformance('DuckDB', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'jellymind-duckdb-'));
    return {
      open: () => DuckDbStore.open({ path: join(folder, 'index.duckdb'), ftsExtension }),
      clean: async () => rmSync(folder, { recursive: true, force: true }),
    };
  });
});
