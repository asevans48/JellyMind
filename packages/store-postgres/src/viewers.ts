import type { ChannelRow, ViewerRow, ViewerStore, Who } from '@jellymind/store';
import { addColumn, json, type Database, type Run } from './index.ts';

/** Added to a database that an earlier version made, without touching what is in it. */
export async function createViewerTables(run: Run, schema: string): Promise<void> {
  // A row without a value was deleted.
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.viewer_rows (
    source text, viewer text, kind text, id text, value jsonb, changed timestamptz NOT NULL, PRIMARY KEY (source, viewer, kind, id))`);
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.channels (
    source text, id text, viewer text NOT NULL, shared boolean NOT NULL, deleted boolean NOT NULL, value jsonb NOT NULL, changed timestamptz NOT NULL, PRIMARY KEY (source, id))`);
  // Which write a row is from. The database hands the numbers out, so they count for every process alike.
  await run(`CREATE SEQUENCE IF NOT EXISTS ${schema}.writes`);
  for (const table of ['viewer_rows', 'channels']) await addColumn(run, schema, table, 'written', 'bigint NOT NULL DEFAULT 0');
  // Deleted before it was ever there.
  await addColumn(run, schema, 'viewer_rows', 'early', 'boolean NOT NULL DEFAULT false');
}

/**
 * The kind of a row that says when everything of another kind, which is its id, was last deleted. It has no value, like
 * any deleted row. A row from an earlier write counts as deleted, also when it only got here afterwards.
 */
const CLEARED = '';
/**
 * Deleting a row that is not there leaves one that says so, for as long as a write from before it may still be on its way.
 * That is seconds at most. Kept for good it would be a row for whatever anybody asks to delete.
 */
const EARLY_MS = 60 * 60_000;

const channelOf = (r: Record<string, unknown>): ChannelRow => ({
  id: String(r['id']), viewer: String(r['viewer']), shared: r['shared'] === true, deleted: r['deleted'] === true, value: r['value'],
});

/** Every write is one statement that locks only the rows it changes. */
export class PostgresViewers implements ViewerStore {
  readonly #db: Database;
  readonly #rows: string;
  readonly #channels: string;
  readonly #numbers: string;
  /** When the early ones were last tidied up by this process. */
  #tidied = -Infinity;
  /** The last write asked for, for each viewer and each channel that has one under way. */
  readonly #turns = new Map<string, Promise<unknown>>();
  constructor(db: Database, schema: string) {
    this.#db = db;
    this.#rows = `${schema}.viewer_rows`;
    this.#channels = `${schema}.channels`;
    this.#numbers = `${schema}.writes`;
  }

  /**
   * Writes for one viewer, or to one channel, go one after another in the order they were asked for. Each takes whichever
   * connection is free, so without this the second of two could arrive first, and the older value would stay. Others do
   * not wait.
   */
  #inTurn<T>(key: string, write: () => Promise<T>): Promise<T> {
    const done = (this.#turns.get(key) ?? Promise.resolve()).then(write, write);
    const turn = done.then(() => undefined, () => undefined);
    this.#turns.set(key, turn);
    void turn.then(() => this.#turns.get(key) === turn && this.#turns.delete(key));
    return done;
  }
  /**
   * The same between processes. Each write first gets a number from the database, and never goes over a row with a higher one.
   * So one that was asked for earlier and held up on its way does not undo a later one that another process has done.
   */
  #numbered<T>(key: string, write: (number: string) => Promise<T>): Promise<T> {
    // Before its turn, or whatever it waits for here would make it look later than it is.
    const number = this.#inTurn(`number ${key}`, () => this.#db.run(`SELECT nextval('${this.#numbers}') AS number`));
    number.catch(() => {});
    return this.#inTurn(key, async () => write(String((await number)[0]?.['number'])));
  }
  /** Asked when reading, so that it holds whichever of the two was faster, and writing needs no look at it. */
  #there = (kind: string) => `value IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${this.#rows} c WHERE c.source = r.source AND c.viewer = r.viewer AND c.kind = '${CLEARED}' AND c.id = ${kind} AND c.written > r.written)`;
  #viewer = ({ source, viewer }: Who) => JSON.stringify(['viewer', source, viewer]);

  async rows({ source, viewer }: Who): Promise<ViewerRow[]> {
    const rows = await this.#db.run(`SELECT kind, id, value FROM ${this.#rows} r WHERE source = $1 AND viewer = $2 AND ${this.#there('r.kind')} ORDER BY kind, id`, [source, viewer]);
    return rows.map((r) => ({ kind: String(r['kind']), id: String(r['id']), value: r['value'] }));
  }
  async count({ source, viewer }: Who, kind: string, except: readonly string[]): Promise<number> {
    const [r] = await this.#db.run(
      `SELECT count(*) AS n FROM ${this.#rows} r WHERE source = $1 AND viewer = $2 AND kind = $3 AND ${this.#there('$3')} AND id <> ALL($4::text[])`, [source, viewer, kind, except]);
    return Number(r?.['n']);
  }
  async #insert(who: Who, rows: readonly ViewerRow[], on: string): Promise<void> {
    // One statement may change a row only once, so of two for the same thing the last counts.
    const unique = [...new Map(rows.map(({ kind, id, value }) => [JSON.stringify([kind, id]), { kind, id, value }])).values()];
    // In one order, so that two devices of a viewer never wait for each other.
    await this.#numbered(this.#viewer(who), (number) => this.#db.run(
      `INSERT INTO ${this.#rows} AS r (source, viewer, kind, id, value, changed, written) SELECT $1, $2, kind, id, value, clock_timestamp(), $4::bigint FROM jsonb_to_recordset($3::jsonb) AS n(kind text, id text, value jsonb) ORDER BY kind, id
       ON CONFLICT (source, viewer, kind, id) DO UPDATE SET value = excluded.value, changed = excluded.changed, written = excluded.written, early = false WHERE ${on}`, [who.source, who.viewer, json(unique), number]));
  }
  put(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    return this.#insert(who, rows, 'r.written < excluded.written');
  }
  add(who: Who, rows: readonly ViewerRow[]): Promise<void> {
    // Something that was deleted without being here was never here, so an older copy of it may still come.
    return this.#insert(who, rows, 'r.early AND r.written < excluded.written');
  }
  async remove(who: Who, kind: string, ids?: readonly string[]): Promise<void> {
    if (ids) return this.#removeThese(who, kind, ids);
    // Locked in the order in which `put` does, or the two could wait for each other. A row that is deleted already gets the
    // number too, so that a write from before this one does not bring it back.
    await this.#numbered(this.#viewer(who), (number) => this.#db.run(
      `WITH these AS MATERIALIZED (SELECT id FROM ${this.#rows} WHERE source = $1 AND viewer = $2 AND kind = $3 AND written < $4::bigint ORDER BY id FOR UPDATE),
       cleared AS (INSERT INTO ${this.#rows} AS c (source, viewer, kind, id, changed, written) VALUES ($1, $2, '${CLEARED}', $3, clock_timestamp(), $4::bigint)
         ON CONFLICT (source, viewer, kind, id) DO UPDATE SET changed = excluded.changed, written = excluded.written WHERE c.written < excluded.written)
       UPDATE ${this.#rows} r SET value = NULL, changed = CASE WHEN r.value IS NULL THEN r.changed ELSE clock_timestamp() END, written = $4::bigint
       FROM these WHERE r.source = $1 AND r.viewer = $2 AND r.kind = $3 AND r.id = these.id`,
      [who.source, who.viewer, kind, number]));
  }
  /** Also those that are not there: the write that makes one may have been asked for before, and still be on its way. */
  async #removeThese(who: Who, kind: string, ids: readonly string[]): Promise<void> {
    await this.#numbered(this.#viewer(who), (number) => this.#db.run(
      `INSERT INTO ${this.#rows} AS r (source, viewer, kind, id, changed, written, early) SELECT $1, $2, $3, id, clock_timestamp(), $4::bigint, true FROM (SELECT DISTINCT id FROM unnest($5::text[]) AS id) AS n ORDER BY id
       ON CONFLICT (source, viewer, kind, id) DO UPDATE SET value = NULL, changed = CASE WHEN r.value IS NULL AND NOT r.early THEN r.changed ELSE excluded.changed END, written = excluded.written WHERE r.written < excluded.written`,
      [who.source, who.viewer, kind, number, ids]));
    if (performance.now() - this.#tidied < EARLY_MS) return;
    this.#tidied = performance.now();
    // Nobody waits for it, and it waits for nobody: one in use is left for the next time.
    void this.tidy().catch(() => {});
  }
  /** Forgets early deletions from longer ago than this. */
  async tidy(ms = EARLY_MS): Promise<void> {
    await this.#db.run(
      `DELETE FROM ${this.#rows} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${this.#rows} WHERE early AND changed < clock_timestamp() - $1::float8 * interval '1 millisecond' FOR UPDATE SKIP LOCKED))`, [ms]);
  }

  async channels({ source, viewer }: Who): Promise<ChannelRow[]> {
    return (await this.#db.run(`SELECT * FROM ${this.#channels} WHERE source = $1 AND (viewer = $2 OR shared) AND NOT deleted ORDER BY id`, [source, viewer])).map(channelOf);
  }
  async channel(source: string, id: string): Promise<ChannelRow | undefined> {
    return (await this.#db.run(`SELECT * FROM ${this.#channels} WHERE source = $1 AND id = $2`, [source, id])).map(channelOf)[0];
  }
  #insertChannel(source: string, r: ChannelRow, then: string) {
    return this.#numbered(JSON.stringify(['channel', source, r.id]), (number) => this.#db.run(
      `INSERT INTO ${this.#channels} AS c (source, id, viewer, shared, deleted, value, changed, written) VALUES ($1, $2, $3, $4, $5, $6::jsonb, clock_timestamp(), $7::bigint) ON CONFLICT (source, id) ${then} RETURNING id`,
      [source, r.id, r.viewer, r.shared, r.deleted, json(r.value), number]));
  }
  async putChannel(source: string, row: ChannelRow): Promise<boolean> {
    const kept = await this.#insertChannel(source, row, `DO UPDATE SET shared = excluded.shared, deleted = excluded.deleted, value = excluded.value, changed = excluded.changed, written = excluded.written
      WHERE c.viewer = excluded.viewer AND c.written < excluded.written`);
    // Not kept either when a later write was faster. That is no reason to refuse this one.
    return kept.length > 0 || (await this.channel(source, row.id))?.viewer === row.viewer;
  }
  async addChannel(source: string, row: ChannelRow): Promise<void> {
    await this.#insertChannel(source, row, 'DO NOTHING');
  }
}
