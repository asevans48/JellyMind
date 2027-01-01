import { renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  ARRAY, arrayValue, DOUBLE, DuckDBInstance, FLOAT, INTEGER, LIST, listValue, VARCHAR, version,
  type DuckDBConnection, type DuckDBType, type DuckDBValue,
} from '@duckdb/node-api';
import type { Filter, Hit, IndexItem, ItemType, SearchStore, StoredItem } from '@jellymind/store';
import { createViewerTables, DuckDbViewers } from './viewers.ts';

type Column = [name: string, sql: string, type: DuckDBType, value: (r: StoredItem) => DuckDBValue];
const list = (v: readonly string[]) => listValue([...v]);
const vectorOf = (v: readonly number[]) => arrayValue([...v]);
const COLUMNS: Column[] = [
  ['id', 'VARCHAR PRIMARY KEY', VARCHAR, (r) => r.item.id],
  ['type', 'VARCHAR', VARCHAR, (r) => r.item.type],
  ['title', 'VARCHAR', VARCHAR, (r) => r.item.title],
  ['year', 'INTEGER', INTEGER, (r) => r.item.year ?? null],
  ['runtime', 'DOUBLE', DOUBLE, (r) => r.item.runtime ?? null],
  ['rating', 'DOUBLE', DOUBLE, (r) => r.item.rating ?? null],
  ['genres', 'VARCHAR[]', LIST(VARCHAR), (r) => list(r.item.genres.map((g) => g.toLowerCase()))],
  ['people', 'VARCHAR', VARCHAR, (r) => r.item.people.join('\n').toLowerCase()],
  // What full text looks through.
  ['words', 'VARCHAR', VARCHAR, ({ item: i }) => [i.title, i.originalTitle, i.seriesTitle, ...i.genres, ...i.tags, ...i.people, ...i.studios, i.tagline, i.overview].filter(Boolean).join('\n')],
  ['text', 'VARCHAR', VARCHAR, (r) => r.text],
  ['hash', 'VARCHAR', VARCHAR, (r) => r.hash],
  ['item', 'VARCHAR', VARCHAR, (r) => JSON.stringify(r.item)],
];

/** Where the build puts the full-text extension for this DuckDB version and machine. */
export const ftsExtensionIn = (vendor: string): string =>
  join(vendor, `duckdb-${version()}-${process.platform}-${process.arch}`, 'fts.duckdb_extension');

export interface DuckDbOptions {
  /** A file, or ":memory:". */
  path: string;
  /** The full-text extension, which ships with the app. Nothing is downloaded. */
  ftsExtension: string;
  log?: ((line: string) => void) | undefined;
}

const quoted = (v: string) => `'${v.replaceAll("'", "''")}'`;
const named = (v: string) => `"${v.replaceAll('"', '""')}"`;

/** Another process has the file open. Its message is DuckDB's own, or that of Windows. */
export const isInUse = (e: unknown): boolean => /could not set lock|used by another process/i.test((e as Error).message);

/** Fails when the file is no JellyMind database, is damaged, or is in use. Changes nothing. */
export async function checkFile(path: string): Promise<void> {
  const db = await DuckDBInstance.create(path, { access_mode: 'READ_ONLY', autoinstall_known_extensions: 'false', autoload_known_extensions: 'false' });
  try {
    const c = await db.connect();
    try {
      for (const table of ['viewer_rows', 'channels', 'state']) await c.runAndReadAll(`SELECT * FROM ${table}`);
    } finally {
      c.closeSync();
    }
  } finally {
    db.closeSync();
  }
}

/**
 * Takes away an index that this version cannot use: of another shape, or with a part missing. It is read from the
 * media server again. The file stays, and so does everything in it that is not the index, above all what belongs to viewers.
 */
async function dropUnusableIndex(c: DuckDBConnection): Promise<boolean> {
  const rows = (await c.runAndReadAll(`SELECT table_name, column_name, data_type FROM duckdb_columns()
    WHERE database_name = current_database() AND schema_name = 'main' AND NOT internal ORDER BY table_name, column_index`)).getRowObjects();
  const tables = new Map<string, string[]>();
  for (const r of rows) {
    const table = String(r['table_name']);
    tables.set(table, [...(tables.get(table) ?? []), `${String(r['column_name'])} ${String(r['data_type'])}`]);
  }
  const is = (table: string, columns: string[]) => tables.get(table)?.join() === columns.join();
  const itemsFit = !tables.has('items') || is('items', COLUMNS.map(([n, sql]) => `${n} ${sql.replace(' PRIMARY KEY', '')}`));
  let vectorsFit = !tables.has('embedders') || is('embedders', ['fingerprint VARCHAR', 'tbl VARCHAR', 'size INTEGER']);
  if (vectorsFit && tables.has('embedders')) {
    const kept = (await c.runAndReadAll('SELECT tbl, size FROM embedders')).getRowObjects();
    vectorsFit = kept.every((r) => is(String(r['tbl']), ['id VARCHAR', 'text VARCHAR', `v FLOAT[${Number(r['size'])}]`]));
  }
  if (itemsFit && vectorsFit) return false;
  await c.run('BEGIN');
  await c.run('DROP SCHEMA IF EXISTS fts_main_items CASCADE');
  for (const table of tables.keys()) if (table === 'items' || table === 'embedders' || /^vectors_\d+$/.test(table)) await c.run(`DROP TABLE ${table}`);
  await c.run('COMMIT');
  return true;
}

/**
 * How many questions to the index DuckDB works on at once. Each one takes up one of the four threads that node has for
 * such work, also while it only waits for its connection. The others are for viewers' own rows and the built-in model.
 */
const READERS = 2;

/** One file on this machine. One process may write to it. */
export class DuckDbStore implements SearchStore {
  readonly #db: DuckDBInstance;
  readonly #readers: readonly DuckDBConnection[];
  readonly #free: DuckDBConnection[];
  readonly #line: ((c: DuckDBConnection) => void)[] = [];
  readonly #writer: DuckDBConnection;
  /** Fingerprint to table and length. Vectors of different lengths cannot share a column. */
  readonly #tables = new Map<string, { table: string; size: number }>();
  readonly viewers: DuckDbViewers;
  #writing: Promise<unknown> = Promise.resolve();
  readonly #path: string;
  #copying: Promise<void> | undefined;
  #copier: DuckDBConnection | undefined;
  #closing = false;

  private constructor(path: string, db: DuckDBInstance, readers: readonly DuckDBConnection[], writer: DuckDBConnection) {
    this.#path = path;
    this.#db = db;
    this.viewers = new DuckDbViewers(db);
    this.#readers = readers;
    this.#free = [...readers];
    this.#writer = writer;
  }

  static async open({ path, ftsExtension, log }: DuckDbOptions): Promise<DuckDbStore> {
    const db = await DuckDBInstance.create(path, { autoinstall_known_extensions: 'false', autoload_known_extensions: 'false', threads: '4' });
    const writer = await db.connect();
    const readers = await Promise.all(Array.from({ length: READERS }, () => db.connect()));
    await writer.run(`LOAD ${quoted(ftsExtension)}`);
    if (await dropUnusableIndex(writer)) log?.('The index in the database does not fit this version, so it is made again. What belongs to viewers stays.');
    const store = new DuckDbStore(path, db, readers, writer);
    await writer.run(`CREATE TABLE IF NOT EXISTS items (${COLUMNS.map(([n, sql]) => `${n} ${sql}`).join(', ')})`);
    await writer.run('CREATE TABLE IF NOT EXISTS embedders (fingerprint VARCHAR PRIMARY KEY, tbl VARCHAR, size INTEGER)');
    await writer.run('CREATE TABLE IF NOT EXISTS state (key VARCHAR PRIMARY KEY, value VARCHAR)');
    await createViewerTables(writer);
    for (const r of await store.#rows('SELECT * FROM embedders')) {
      store.#tables.set(String(r['fingerprint']), { table: String(r['tbl']), size: Number(r['size']) });
    }
    const indexed = await store.#rows(`SELECT 1 FROM duckdb_schemas() WHERE schema_name = 'fts_main_items'`);
    if (!indexed.length) await store.finish();
    return store;
  }

  /**
   * Readers and writers go on meanwhile: the copy is what the database was when it began. It gets its name only once it
   * is complete.
   */
  async copyTo(path: string): Promise<void> {
    if (this.#copying) throw new Error('A copy is being made already');
    this.#copying = this.#copy(path).finally(() => (this.#copying = undefined));
    return this.#copying;
  }
  async #copy(path: string): Promise<void> {
    const part = `${path}.part`;
    const clear = () => [part, `${part}.wal`].forEach((f) => rmSync(f, { force: true }));
    const c = (this.#copier = await this.#db.connect());
    try {
      clear();
      const [from] = (await c.runAndReadAll('SELECT current_database() AS name')).getRowObjects();
      const to = `copy_${Date.now()}`;
      await c.run(`ATTACH ${quoted(part)} AS ${to}`);
      try {
        if (this.#closing) throw new Error('The database is closing');
        await c.run(`COPY FROM DATABASE ${named(String(from?.['name']))} TO ${to}`);
      } finally {
        // Also writes the last of it to the file.
        await c.run(`DETACH ${to}`);
      }
      renameSync(part, path);
    } catch (e) {
      clear();
      throw e;
    } finally {
      this.#copier = undefined;
      c.closeSync();
    }
  }
  size(): number {
    return [this.#path, `${this.#path}.wal`].reduce((sum, f) => sum + (statSync(f, { throwIfNoEntry: false })?.size ?? 0), 0);
  }

  async close(): Promise<void> {
    // A copy that is not finished is worth less than a quick stop. The next one is made after the next start.
    this.#closing = true;
    this.#copier?.interrupt();
    await Promise.all([this.#writing, this.viewers.idle(), this.#copying?.catch(() => {})]);
    for (const c of this.#readers) c.closeSync();
    this.#writer.closeSync();
    this.#db.closeSync();
  }

  async #rows(sql: string, values: DuckDBValue[] = [], types?: DuckDBType[]): Promise<Record<string, DuckDBValue>[]> {
    const c = this.#free.pop() ?? (await new Promise<DuckDBConnection>((r) => this.#line.push(r)));
    try {
      return (await c.runAndReadAll(sql, values, types)).getRowObjects();
    } finally {
      const next = this.#line.shift();
      if (next) next(c);
      else this.#free.push(c);
    }
  }
  /** Writes happen one after another, each all or nothing. */
  #write<T>(f: (c: DuckDBConnection) => Promise<T>): Promise<T> {
    const run = this.#writing.then(async () => {
      await this.#writer.run('BEGIN');
      try {
        const out = await f(this.#writer);
        await this.#writer.run('COMMIT');
        return out;
      } catch (e) {
        await this.#writer.run('ROLLBACK').catch(() => {});
        throw e;
      }
    });
    this.#writing = run.catch(() => {});
    return run;
  }

  async hashes(): Promise<Map<string, string>> {
    return new Map((await this.#rows('SELECT id, hash FROM items')).map((r) => [String(r['id']), String(r['hash'])]));
  }
  async all(): Promise<IndexItem[]> {
    return (await this.#rows('SELECT item FROM items')).map((r) => JSON.parse(String(r['item'])) as IndexItem);
  }

  async upsert(records: readonly StoredItem[]): Promise<void> {
    if (!records.length) return;
    await this.#write(async (c) => {
      const names = COLUMNS.map(([n]) => n);
      const insert = await c.prepare(
        `INSERT INTO items (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})
         ON CONFLICT (id) DO UPDATE SET ${names.slice(1).map((n) => `${n} = excluded.${n}`).join(', ')}`,
      );
      for (const r of records) {
        insert.bind(COLUMNS.map(([, , , value]) => value(r)), COLUMNS.map(([, , type]) => type));
        await insert.run();
      }
      for (const { table } of this.#tables.values()) {
        await c.run(`DELETE FROM ${table} v USING items i WHERE i.id = v.id AND i.text <> v.text`);
      }
    });
  }

  async remove(ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    await this.#write(async (c) => {
      for (const table of ['items', ...[...this.#tables.values()].map((t) => t.table)]) {
        await c.run(`DELETE FROM ${table} WHERE list_contains($1, id)`, [list(ids)], [LIST(VARCHAR)]);
      }
    });
  }

  async finish(): Promise<void> {
    await this.#write((c) => c.run(`PRAGMA create_fts_index('items', 'id', 'words', overwrite = 1)`));
  }

  async missing(fingerprint: string, limit: number): Promise<{ id: string; text: string }[]> {
    const t = this.#tables.get(fingerprint);
    const rows = await this.#rows(
      `SELECT id, text FROM items ${t ? `WHERE id NOT IN (SELECT id FROM ${t.table})` : ''} ORDER BY type = 'Episode', id LIMIT ${Number(limit)}`,
    );
    return rows.map((r) => ({ id: String(r['id']), text: String(r['text']) }));
  }

  async putVectors(fingerprint: string, vectors: readonly { id: string; text: string; vector: readonly number[] }[]): Promise<void> {
    const size = vectors[0]?.vector.length;
    if (!size) return;
    await this.#write(async (c) => {
      let t = this.#tables.get(fingerprint);
      if (!t) {
        const used = new Set([...this.#tables.values()].map((x) => x.table));
        let n = 1;
        while (used.has(`vectors_${n}`)) n++;
        t = { table: `vectors_${n}`, size };
        await c.run(`CREATE OR REPLACE TABLE ${t.table} (id VARCHAR PRIMARY KEY, text VARCHAR, v FLOAT[${size}])`);
        await c.run('INSERT OR REPLACE INTO embedders VALUES ($1, $2, $3)', [fingerprint, t.table, size]);
        this.#tables.set(fingerprint, t);
      }
      const insert = await c.prepare(
        `INSERT OR REPLACE INTO ${t.table} SELECT id, text, $3 FROM items WHERE id = $1 AND text = $2`,
      );
      for (const { id, text, vector } of vectors) {
        if (vector.length !== t.size) throw new Error(`A vector has ${vector.length} numbers instead of ${t.size}`);
        insert.bind([id, text, vectorOf(vector)], [VARCHAR, VARCHAR, ARRAY(FLOAT, t.size)]);
        await insert.run();
      }
    });
  }

  async coverage(fingerprint: string): Promise<{ done: number; total: number }> {
    const t = this.#tables.get(fingerprint);
    const [r] = await this.#rows(`SELECT (SELECT count(*) FROM items) AS total, ${t ? `(SELECT count(*) FROM ${t.table})` : '0'} AS done`);
    return { done: Number(r?.['done']), total: Number(r?.['total']) };
  }

  async vectors(fingerprint: string, types: readonly ItemType[]): Promise<Map<string, number[]>> {
    const t = this.#tables.get(fingerprint);
    if (!t) return new Map();
    const rows = await this.#rows(`SELECT id, v FROM ${t.table} JOIN items USING (id) WHERE list_contains($1, type) ORDER BY id`, [list(types)], [LIST(VARCHAR)]);
    return new Map(rows.map((r) => [String(r['id']), [...(r['v'] as unknown as { items: number[] }).items]]));
  }

  async keepOnly(fingerprints: readonly string[]): Promise<void> {
    for (const [fingerprint, { table }] of this.#tables) {
      if (fingerprints.includes(fingerprint)) continue;
      await this.#write(async (c) => {
        await c.run(`DROP TABLE ${table}`);
        await c.run('DELETE FROM embedders WHERE fingerprint = $1', [fingerprint]);
      });
      this.#tables.delete(fingerprint);
    }
  }

  /** Conditions and their values, numbered from `first`. */
  #where(f: Filter, first: number): { sql: string; values: DuckDBValue[]; types: DuckDBType[] } {
    const sql: string[] = ['true'];
    const values: DuckDBValue[] = [];
    const types: DuckDBType[] = [];
    const add = (condition: (p: string) => string, value: DuckDBValue, type: DuckDBType) => {
      sql.push(condition(`$${first + values.length}`));
      values.push(value);
      types.push(type);
    };
    if (f.types?.length) add((p) => `list_contains(${p}, i.type)`, list(f.types), LIST(VARCHAR));
    for (const g of f.genres ?? []) add((p) => `list_contains(i.genres, ${p})`, g.toLowerCase(), VARCHAR);
    for (const g of f.notGenres ?? []) add((p) => `NOT list_contains(i.genres, ${p})`, g.toLowerCase(), VARCHAR);
    for (const name of f.people ?? []) add((p) => `contains(i.people, ${p})`, name.toLowerCase(), VARCHAR);
    // Kept one on each line.
    for (const name of f.notPeople ?? []) add((p) => `NOT list_contains(string_split(i.people, chr(10)), ${p})`, name.toLowerCase(), VARCHAR);
    if (f.yearFrom !== undefined) add((p) => `i.year >= ${p}`, f.yearFrom, INTEGER);
    if (f.yearTo !== undefined) add((p) => `i.year <= ${p}`, f.yearTo, INTEGER);
    if (f.maxRuntime !== undefined) add((p) => `i.runtime <= ${p}`, f.maxRuntime, DOUBLE);
    if (f.minRating !== undefined) add((p) => `i.rating >= ${p}`, f.minRating, DOUBLE);
    return { sql: sql.join(' AND '), values, types };
  }
  async #hits(from: string, score: string, first: DuckDBValue, type: DuckDBType, filter: Filter, limit: number): Promise<Hit[]> {
    const w = this.#where(filter, 2);
    const rows = await this.#rows(
      `SELECT id, score FROM (SELECT i.id AS id, ${score} AS score FROM ${from} WHERE ${w.sql}) WHERE score IS NOT NULL ORDER BY score DESC, id LIMIT ${Number(limit)}`,
      [first, ...w.values], [type, ...w.types],
    );
    return rows.map((r) => ({ id: String(r['id']), score: Number(r['score']) }));
  }
  async lexical(text: string, filter: Filter, limit: number): Promise<Hit[]> {
    // Its own marks are not a word to it, so names such as O'Hara are split the way they were indexed.
    return this.#hits('items i', 'fts_main_items.match_bm25(i.id, $1)', text, VARCHAR, filter, limit);
  }
  async nearest(fingerprint: string, vector: readonly number[], filter: Filter, limit: number): Promise<Hit[]> {
    const t = this.#tables.get(fingerprint);
    if (!t || t.size !== vector.length) return [];
    return this.#hits(`${t.table} v JOIN items i USING (id)`, 'array_cosine_similarity(v.v, $1)', vectorOf(vector), ARRAY(FLOAT, t.size), filter, limit);
  }

  async getState(key: string): Promise<string | undefined> {
    const [r] = await this.#rows('SELECT value FROM state WHERE key = $1', [key]);
    return r && String(r['value']);
  }
  async setState(key: string, value: string): Promise<void> {
    await this.#write((c) => c.run('INSERT OR REPLACE INTO state VALUES ($1, $2)', [key, value]));
  }
}
