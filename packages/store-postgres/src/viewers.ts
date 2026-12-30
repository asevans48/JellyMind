import type { ChannelRow, ViewerRow, ViewerStore, Who } from '@jellymind/store';
import { json, type Database, type Run } from './index.ts';

/** Added to a database that an earlier version made, without touching what is in it. */
export async function createViewerTables(run: Run, schema: string): Promise<void> {
  // A row without a value was deleted.
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.viewer_rows (
    source text, viewer text, kind text, id text, value jsonb, changed timestamptz NOT NULL, PRIMARY KEY (source, viewer, kind, id))`);
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.channels (
    source text, id text, viewer text NOT NULL, shared boolean NOT NULL, deleted boolean NOT NULL, value jsonb NOT NULL, changed timestamptz NOT NULL, PRIMARY KEY (source, id))`);
}

const channelOf = (r: Record<string, unknown>): ChannelRow => ({
  id: String(r['id']), viewer: String(r['viewer']), shared: r['shared'] === true, deleted: r['deleted'] === true, value: r['value'],
});

/** Every write is one statement that locks only the rows it changes. */
export class PostgresViewers implements ViewerStore {
  readonly #db: Database;
  readonly #rows: string;
  readonly #channels: string;
  /** The last write asked for, for each viewer and each channel that has one under way. */
  readonly #turns = new Map<string, Promise<unknown>>();
  constructor(db: Database, schema: string) {
    this.#db = db;
    this.#rows = `${schema}.viewer_rows`;
    this.#channels = `${schema}.channels`;
  }

  /**
   * Writes for one viewer, or to one channel, go one after another in the order they were asked for. Each takes whichever
   * connection is free, so without this the second of two could arrive first, and the older value would stay. Others do
   * not wait. This holds within one process.
   */
  #inTurn<T>(key: string, write: () => Promise<T>): Promise<T> {
    const done = (this.#turns.get(key) ?? Promise.resolve()).then(write, write);
    const turn = done.then(() => undefined, () => undefined);
    this.#turns.set(key, turn);
    void turn.then(() => this.#turns.get(key) === turn && this.#turns.delete(key));
    return done;
  }
  #viewer = ({ source, viewer }: Who) => JSON.stringify(['viewer', source, viewer]);

  async rows({ source, viewer }: Who): Promise<ViewerRow[]> {
    const rows = await this.#db.run(`SELECT kind, id, value FROM ${this.#rows} WHERE source = $1 AND viewer = $2 AND value IS NOT NULL ORDER BY kind, id`, [source, viewer]);
    return rows.map((r) => ({ kind: String(r['kind']), id: String(r['id']), value: r['value'] }));
  }
  async count({ source, viewer }: Who, kind: string, except: readonly string[]): Promise<number> {
    const [r] = await this.#db.run(
      `SELECT count(*) AS n FROM ${this.#rows} WHERE source = $1 AND viewer = $2 AND kind = $3 AND value IS NOT NULL AND id <> ALL($4::text[])`, [source, viewer, kind, except]);
    return Number(r?.['n']);
  }
  async #insert(who: Who, rows: readonly ViewerRow[], then: string): Promise<void> {
    // One statement may change a row only once, so of two for the same thing the last counts.
    const unique = [...new Map(rows.map(({ kind, id, value }) => [JSON.stringify([kind, id]), { kind, id, value }])).values()];
    // In one order, so that two devices of a viewer never wait for each other.
    await this.#inTurn(this.#viewer(who), () => this.#db.run(
      `INSERT INTO ${this.#rows} SELECT $1, $2, kind, id, value, clock_timestamp() FROM jsonb_to_recordset($3::jsonb) AS r(kind text, id text, value jsonb) ORDER BY kind, id
       ON CONFLICT (source, viewer, kind, id) ${then}`, [who.source, who.viewer, json(unique)]));
  }
  put(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    return this.#insert(who, rows, 'DO UPDATE SET value = excluded.value, changed = excluded.changed');
  }
  add(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    return this.#insert(who, rows, 'DO NOTHING');
  }
  async remove(who: Who, kind: string, ids?: readonly string[]): Promise<void> {
    await this.#inTurn(this.#viewer(who), () => this.#db.run(
      `UPDATE ${this.#rows} SET value = NULL, changed = clock_timestamp() WHERE source = $1 AND viewer = $2 AND kind = $3 AND value IS NOT NULL${ids ? ' AND id = ANY($4::text[])' : ''}`,
      [who.source, who.viewer, kind, ...(ids ? [ids] : [])]));
  }

  async channels({ source, viewer }: Who): Promise<ChannelRow[]> {
    return (await this.#db.run(`SELECT * FROM ${this.#channels} WHERE source = $1 AND (viewer = $2 OR shared) AND NOT deleted ORDER BY id`, [source, viewer])).map(channelOf);
  }
  async channel(source: string, id: string): Promise<ChannelRow | undefined> {
    return (await this.#db.run(`SELECT * FROM ${this.#channels} WHERE source = $1 AND id = $2`, [source, id])).map(channelOf)[0];
  }
  #insertChannel(source: string, r: ChannelRow, then: string) {
    return this.#inTurn(JSON.stringify(['channel', source, r.id]), () => this.#db.run(
      `INSERT INTO ${this.#channels} AS c VALUES ($1, $2, $3, $4, $5, $6::jsonb, clock_timestamp()) ON CONFLICT (source, id) ${then} RETURNING id`,
      [source, r.id, r.viewer, r.shared, r.deleted, json(r.value)]));
  }
  async putChannel(source: string, row: ChannelRow): Promise<boolean> {
    const kept = await this.#insertChannel(source, row, `DO UPDATE SET shared = excluded.shared, deleted = excluded.deleted, value = excluded.value, changed = excluded.changed
      WHERE c.viewer = excluded.viewer`);
    return kept.length > 0;
  }
  async addChannel(source: string, row: ChannelRow): Promise<void> {
    await this.#insertChannel(source, row, 'DO NOTHING');
  }
}
