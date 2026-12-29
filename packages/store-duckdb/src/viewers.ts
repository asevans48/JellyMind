import type { DuckDBConnection, DuckDBInstance, DuckDBValue } from '@duckdb/node-api';
import type { ChannelRow, ViewerRow, ViewerStore, Who } from '@jellymind/store';

/** Added to a file that an earlier version made, without touching what is in it. */
export async function createViewerTables(c: DuckDBConnection): Promise<void> {
  // A row without a value was deleted.
  await c.run(`CREATE TABLE IF NOT EXISTS viewer_rows (
    source VARCHAR, viewer VARCHAR, kind VARCHAR, id VARCHAR, value VARCHAR, changed TIMESTAMPTZ, PRIMARY KEY (source, viewer, kind, id))`);
  await c.run(`CREATE TABLE IF NOT EXISTS channels (
    source VARCHAR, id VARCHAR, viewer VARCHAR, shared BOOLEAN, deleted BOOLEAN, value VARCHAR, changed TIMESTAMPTZ, PRIMARY KEY (source, id))`);
}

const NOW = 'current_timestamp';
const INSERT = `INSERT INTO viewer_rows VALUES ($1, $2, $3, $4, $5, ${NOW}) ON CONFLICT (source, viewer, kind, id)`;
const CHANNEL = `INSERT INTO channels VALUES ($1, $2, $3, $4, $5, $6, ${NOW}) ON CONFLICT (source, id)`;
const channelOf = (r: Record<string, DuckDBValue>): ChannelRow => ({
  id: String(r['id']), viewer: String(r['viewer']), shared: r['shared'] === true, deleted: r['deleted'] === true, value: JSON.parse(String(r['value'])) as unknown,
});
const valuesOf = (source: string, r: ChannelRow): DuckDBValue[] => [source, r.id, r.viewer, r.shared, r.deleted, JSON.stringify(r.value)];

/**
 * Each piece of work has a connection of its own, so it does not wait for the index to be written. DuckDB refuses
 * two changes of one row at the same time, so the writes of one viewer, or to one channel, go one after another.
 */
export class DuckDbViewers implements ViewerStore {
  readonly #db: DuckDBInstance;
  readonly #lines = new Map<string, Promise<unknown>>();
  constructor(db: DuckDBInstance) {
    this.#db = db;
  }

  async #with<T>(f: (c: DuckDBConnection) => Promise<T>): Promise<T> {
    const c = await this.#db.connect();
    try {
      return await f(c);
    } finally {
      c.closeSync();
    }
  }
  #read(sql: string, values: DuckDBValue[]): Promise<Record<string, DuckDBValue>[]> {
    return this.#with(async (c) => (await c.runAndReadAll(sql, values)).getRowObjects());
  }
  /** Behind the earlier writes of the same line. */
  #write<T>(line: string[], f: (c: DuckDBConnection) => Promise<T>): Promise<T> {
    const key = JSON.stringify(line);
    const run = (this.#lines.get(key) ?? Promise.resolve()).then(() => this.#with(f));
    const settled = run.catch(() => {}).then(() => {
      if (this.#lines.get(key) === settled) this.#lines.delete(key);
    });
    this.#lines.set(key, settled);
    return run;
  }
  async idle(): Promise<void> {
    await Promise.all(this.#lines.values());
  }

  async rows({ source, viewer }: Who): Promise<ViewerRow[]> {
    const rows = await this.#read('SELECT kind, id, value FROM viewer_rows WHERE source = $1 AND viewer = $2 AND value IS NOT NULL ORDER BY kind, id', [source, viewer]);
    return rows.map((r) => ({ kind: String(r['kind']), id: String(r['id']), value: JSON.parse(String(r['value'])) as unknown }));
  }
  async count({ source, viewer }: Who, kind: string, except: readonly string[]): Promise<number> {
    const [r] = await this.#read(
      `SELECT count(*) AS n FROM viewer_rows WHERE source = $1 AND viewer = $2 AND kind = $3 AND value IS NOT NULL
       AND id NOT IN (SELECT unnest(from_json($4, '["VARCHAR"]')))`, [source, viewer, kind, JSON.stringify(except)]);
    return Number(r?.['n']);
  }
  #insert({ source, viewer }: Who, rows: readonly ViewerRow[], then: string): Promise<void> {
    return this.#write([source, viewer], async (c) => {
      if (rows.length > 1) await c.run('BEGIN');
      const insert = await c.prepare(`${INSERT} ${then}`);
      for (const { kind, id, value } of rows) {
        insert.bind([source, viewer, kind, id, JSON.stringify(value)]);
        await insert.run();
      }
      // Without this the connection closes, and nothing was written.
      if (rows.length > 1) await c.run('COMMIT');
    });
  }
  put(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    return this.#insert(who, rows, 'DO UPDATE SET value = excluded.value, changed = excluded.changed');
  }
  add(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    return this.#insert(who, rows, 'DO NOTHING');
  }
  async remove({ source, viewer }: Who, kind: string, ids?: readonly string[]): Promise<void> {
    const which = ids ? ` AND id IN (SELECT unnest(from_json($4, '["VARCHAR"]')))` : '';
    await this.#write([source, viewer], (c) => c.run(
      `UPDATE viewer_rows SET value = NULL, changed = ${NOW} WHERE source = $1 AND viewer = $2 AND kind = $3 AND value IS NOT NULL${which}`,
      [source, viewer, kind, ...(ids ? [JSON.stringify(ids)] : [])]));
  }

  async channels({ source, viewer }: Who): Promise<ChannelRow[]> {
    return (await this.#read('SELECT * FROM channels WHERE source = $1 AND (viewer = $2 OR shared) AND NOT deleted ORDER BY id', [source, viewer])).map(channelOf);
  }
  async channel(source: string, id: string): Promise<ChannelRow | undefined> {
    return (await this.#read('SELECT * FROM channels WHERE source = $1 AND id = $2', [source, id])).map(channelOf)[0];
  }
  putChannel(source: string, row: ChannelRow): Promise<boolean> {
    return this.#write([source, 'channel', row.id], async (c) => {
      const kept = await c.runAndReadAll(
        `${CHANNEL} DO UPDATE SET shared = excluded.shared, deleted = excluded.deleted, value = excluded.value, changed = excluded.changed
         WHERE channels.viewer = excluded.viewer RETURNING id`, valuesOf(source, row));
      return kept.getRowObjects().length > 0;
    });
  }
  async addChannel(source: string, row: ChannelRow): Promise<void> {
    await this.#write([source, 'channel', row.id], (c) => c.run(`${CHANNEL} DO NOTHING`, valuesOf(source, row)));
  }
}
