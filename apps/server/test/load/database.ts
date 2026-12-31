import { connect } from '@jellymind/store-postgres';

/** Names a Postgres server with pgvector, for tests only. Nothing in its databases is touched: each test makes one of its own. */
export const DATABASE_KEY = 'JELLYMIND_TEST_DATABASE_URL';

export async function ownDatabase(server: string): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `jellymind_test_${process.pid}_${Date.now().toString(36)}`;
  const admin = async (sql: string) => {
    const db = connect(server, { most: 1 });
    try {
      await db.run(sql);
    } finally {
      await db.close();
    }
  };
  await admin(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  // Those that were killed may still count as connected.
  return { url: url.href, drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}
