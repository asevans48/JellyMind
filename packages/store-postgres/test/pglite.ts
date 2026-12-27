import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import type { Database, Run } from '../src/index.ts';

/** Real Postgres with pgvector, compiled to run inside the test. `folder` keeps the data. */
export async function pglite(folder?: string): Promise<Database> {
  const db = await PGlite.create({ ...(folder ? { dataDir: folder } : {}), extensions: { vector } });
  return {
    run: async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows,
    transaction: (work) => db.transaction((tx) => {
      const run: Run = async (sql, values) => (await tx.query<Record<string, unknown>>(sql, values)).rows;
      return work(run);
    }),
    close: () => db.close(),
  };
}
