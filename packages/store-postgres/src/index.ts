import type { Filter, Hit, IndexItem, ItemType, Part, SearchStore, StoredItem } from '@jellymind/store';
import pg from 'pg';
import { createPlaces, PostgresPlaces } from './places.ts';
import { createSharing, PostgresShared } from './shared.ts';
import { createViewerTables, PostgresViewers } from './viewers.ts';

type Row = Record<string, unknown>;
export type Run = (sql: string, values?: unknown[]) => Promise<Row[]>;
/** The little of a database client the store needs, so tests can bring their own Postgres. */
export interface Database {
  run: Run;
  /** All or nothing. */
  transaction<T>(work: (run: Run) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Longer than any question takes. A connection that went quiet, as when a cable is pulled, would otherwise be waited for without end. */
const ANSWER_MS = 120_000;
/** A connection pool to a Postgres server. The address holds the password, so it is never put in an error. */
export function connect(url: string, { most = 6, answerMs = ANSWER_MS }: { most?: number; answerMs?: number } = {}): Database {
  const pool = new pg.Pool({ connectionString: url, max: most, connectionTimeoutMillis: Math.min(10_000, answerMs), query_timeout: answerMs, keepAlive: true });
  // A server that restarts drops idle connections. The next question opens a new one.
  pool.on('error', () => {});
  return {
    run: async (sql, values) => (await pool.query(sql, values)).rows as Row[],
    transaction: async (work) => {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const out = await work(async (sql, values) => (await client.query(sql, values)).rows as Row[]);
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => (broken = true));
        throw e;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

const COLUMNS = {
  id: 'text', type: 'text', title: 'text', names: 'text', plot: 'text', year: 'int', runtime: 'float8', rating: 'float8',
  genres: 'text[]', people: 'text', source: 'text', hash: 'text', item: 'jsonb',
};
/** Lower case, without accents or marks, so both sides of a search are split the same way. */
const words = (s: string): string[] => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const indexed = (...parts: (string | undefined)[]) => words(parts.filter(Boolean).join(' ')).join(' ');
/** Postgres has no way to store this character. */
const NUL = String.fromCodePoint(0);
const clean = (s: string) => s.replaceAll(NUL, '').toWellFormed();

function record({ item: i, hash, text }: StoredItem): Row {
  return {
    id: i.id, type: i.type, title: indexed(i.title, i.originalTitle, i.seriesTitle), names: indexed(...i.people, ...i.genres, ...i.tags, ...i.studios),
    plot: indexed(i.tagline, i.overview), year: i.year ?? null, runtime: i.runtime ?? null, rating: i.rating ?? null,
    genres: i.genres.map((g) => g.toLowerCase()), people: i.people.join('\n').toLowerCase(), source: text, hash, item: i,
  };
}
/** What is worked out about the library, by the one that does the background work. Other small values are any process's own. */
const WORKED_OUT: Record<string, Part> = { themes: 'themes', genres: 'genres' };
/** For a table that an earlier version made. Altering one waits for everybody who uses it, so only when it has to be. */
export async function addColumn(run: Run, schema: string, table: string, column: string, type: string): Promise<void> {
  const there = await run('SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3', [schema, table, column]);
  if (!there.length) await run(`ALTER TABLE ${schema}.${table} ADD COLUMN ${column} ${type}`);
}
export const json = (value: unknown) => JSON.stringify(value, (_, v: unknown) => (typeof v === 'string' ? clean(v) : v));

export interface PostgresOptions {
  db: Database;
  /** Connections of their own for short questions that must not wait behind long ones: who does the work, and what changed. */
  quick?: Database | undefined;
  schema?: string;
  placeMs?: number;
  lockMs?: number;
}
/** Any Postgres with the pgvector extension. Everything is kept in one schema of its own. */
export class PostgresStore implements SearchStore {
  readonly #db: Database;
  readonly #s: string;
  readonly places: PostgresPlaces;
  readonly viewers: PostgresViewers;
  readonly shared: PostgresShared;
  readonly #quick: Database | undefined;

  private constructor({ db, quick, schema = 'jellymind', placeMs, lockMs }: PostgresOptions) {
    this.shared = new PostgresShared(db, (quick ?? db).run, schema, lockMs);
    this.#quick = quick;
    this.places = new PostgresPlaces(db, schema, placeMs);
    this.viewers = new PostgresViewers(db, schema);
    this.#db = db;
    this.#s = schema;
  }

  static async open(options: PostgresOptions): Promise<PostgresStore> {
    const { db, quick, schema = 'jellymind' } = options;
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Not a usable schema name');
    try {
      await db.transaction(async (run) => {
        // Two processes that start together would otherwise both try to create everything.
        await run('SELECT pg_advisory_xact_lock(7355608)');
        if (!(await run(`SELECT 1 FROM pg_extension WHERE extname = 'vector'`)).length) await run('CREATE EXTENSION vector');
        await run(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
        await run(`CREATE TABLE IF NOT EXISTS ${schema}.items (${Object.entries(COLUMNS).map(([n, t]) => `${n} ${t}`).join(', ')}, ts tsvector, PRIMARY KEY (id))`);
        // Asked first, because even an index that is there already makes this wait for everybody who writes.
        if (!(await run('SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = $2', [schema, 'items_ts'])).length) await run(`CREATE INDEX items_ts ON ${schema}.items USING gin (ts)`);
        // No length on the column, since each embedder has its own. Searches look at every row, which is fast enough at this size.
        await run(`CREATE TABLE IF NOT EXISTS ${schema}.vectors (
          fingerprint text, id text REFERENCES ${schema}.items ON DELETE CASCADE, v vector NOT NULL, PRIMARY KEY (fingerprint, id))`);
        await addColumn(run, schema, 'vectors', 'written', 'bigint NOT NULL DEFAULT 0');
        await run(`CREATE TABLE IF NOT EXISTS ${schema}.state (key text PRIMARY KEY, value text NOT NULL)`);
        await createPlaces(run, schema);
        await createSharing(run, schema);
        await createViewerTables(run, schema);
      });
    } catch (e) {
      await db.close().catch(() => {});
      await quick?.close().catch(() => {});
      if (/extension/i.test((e as Error).message)) throw new Error('The database needs the pgvector extension, and this user may not add it', { cause: e });
      throw e;
    }
    return new PostgresStore(options);
  }
  async close(): Promise<void> {
    await Promise.all([this.#db.close(), this.#quick?.close()]);
  }
  /** Every change to the index goes through here: all of it or nothing, only by whoever may, and with a new number for the others to notice. */
  #write(part: Part, work: (run: Run, version: number) => Promise<unknown>): Promise<void> {
    return this.#db.transaction(async (run) => {
      await this.shared.lock.check(run);
      await work(run, await this.shared.changed(run, part));
    });
  }

  async hashes(): Promise<Map<string, string>> {
    return new Map((await this.#db.run(`SELECT id, hash FROM ${this.#s}.items`)).map((r) => [String(r['id']), String(r['hash'])]));
  }
  async all(): Promise<IndexItem[]> {
    return (await this.#db.run(`SELECT item FROM ${this.#s}.items`)).map((r) => r['item'] as IndexItem);
  }

  async upsert(records: readonly StoredItem[]): Promise<void> {
    if (!records.length) return;
    const unique = [...new Map(records.map((r) => [r.item.id, record(r)])).values()];
    const names = Object.keys(COLUMNS);
    await this.#write('items', async (run) => {
      await run(`DELETE FROM ${this.#s}.vectors v USING ${this.#s}.items i, jsonb_to_recordset($1::jsonb) AS r(id text, source text)
        WHERE i.id = r.id AND v.id = r.id AND i.source <> r.source`, [json(unique.map(({ id, source }) => ({ id, source })))]);
      await run(
        `INSERT INTO ${this.#s}.items (${names.join(', ')}, ts)
         SELECT ${names.join(', ')}, setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', names), 'B') || setweight(to_tsvector('english', plot), 'C')
         FROM jsonb_to_recordset($1::jsonb) AS r(${Object.entries(COLUMNS).map(([n, t]) => `${n} ${t}`).join(', ')})
         ON CONFLICT (id) DO UPDATE SET ${[...names.slice(1), 'ts'].map((n) => `${n} = excluded.${n}`).join(', ')}`,
        [json(unique)],
      );
    });
  }
  async remove(ids: readonly string[]): Promise<void> {
    if (ids.length) await this.#write('items', (run) => run(`DELETE FROM ${this.#s}.items WHERE id = ANY($1::text[])`, [ids]));
  }
  /** Postgres keeps its full-text index up to date by itself. */
  async finish(): Promise<void> {}

  async missing(fingerprint: string, limit: number): Promise<{ id: string; text: string }[]> {
    const rows = await this.#db.run(
      `SELECT id, source FROM ${this.#s}.items i WHERE NOT EXISTS (SELECT 1 FROM ${this.#s}.vectors v WHERE v.fingerprint = $1 AND v.id = i.id)
       ORDER BY type = 'Episode', id LIMIT $2`, [fingerprint, limit],
    );
    return rows.map((r) => ({ id: String(r['id']), text: String(r['source']) }));
  }
  async putVectors(fingerprint: string, vectors: readonly { id: string; text: string; vector: readonly number[] }[]): Promise<void> {
    const size = vectors[0]?.vector.length;
    if (!size) return;
    if (vectors.some((v) => v.vector.length !== size)) throw new Error('Vectors from one embedder must have one length');
    await this.#write('vectors', (run, version) => run(
      `INSERT INTO ${this.#s}.vectors (fingerprint, id, v, written)
       SELECT $1, i.id, r.v::vector, $3::bigint FROM jsonb_to_recordset($2::jsonb) AS r(id text, source text, v text) JOIN ${this.#s}.items i ON i.id = r.id AND i.source = r.source
       ON CONFLICT (fingerprint, id) DO UPDATE SET v = excluded.v, written = excluded.written`,
      [fingerprint, json(vectors.map(({ id, text, vector }) => ({ id, source: text, v: `[${vector.join(',')}]` }))), version],
    ));
  }
  async coverage(fingerprint: string): Promise<{ done: number; total: number }> {
    const [r] = await this.#db.run(
      `SELECT (SELECT count(*) FROM ${this.#s}.items) AS total, (SELECT count(*) FROM ${this.#s}.vectors WHERE fingerprint = $1) AS done`, [fingerprint],
    );
    return { done: Number(r?.['done']), total: Number(r?.['total']) };
  }
  async vectors(fingerprint: string, types: readonly ItemType[]): Promise<Map<string, number[]>> {
    const rows = await this.#db.run(
      `SELECT v.id, v.v::text AS v FROM ${this.#s}.vectors v JOIN ${this.#s}.items i USING (id) WHERE v.fingerprint = $1 AND i.type = ANY($2::text[]) ORDER BY v.id`,
      [fingerprint, types],
    );
    return new Map(rows.map((r) => [String(r['id']), JSON.parse(String(r['v'])) as number[]]));
  }
  async keepOnly(fingerprints: readonly string[]): Promise<void> {
    await this.#write('vectors', (run) => run(`DELETE FROM ${this.#s}.vectors WHERE fingerprint <> ALL($1::text[])`, [fingerprints]));
  }

  /** Conditions, with their values added to the ones given. */
  #where(f: Filter, values: unknown[]): string {
    const sql = ['true'];
    const add = (condition: (p: string) => string, value: unknown) => sql.push(condition(`$${values.push(value)}`));
    if (f.types?.length) add((p) => `i.type = ANY(${p}::text[])`, f.types);
    if (f.genres?.length) add((p) => `i.genres @> ${p}::text[]`, f.genres.map((g) => g.toLowerCase()));
    if (f.notGenres?.length) add((p) => `NOT i.genres && ${p}::text[]`, f.notGenres.map((g) => g.toLowerCase()));
    for (const name of f.people ?? []) add((p) => `strpos(i.people, ${p}::text) > 0`, name.toLowerCase());
    // Kept one on each line.
    if (f.notPeople?.length) add((p) => `NOT string_to_array(i.people, chr(10)) && ${p}::text[]`, f.notPeople.map((n) => n.toLowerCase()));
    if (f.yearFrom !== undefined) add((p) => `i.year >= ${p}::int`, f.yearFrom);
    if (f.yearTo !== undefined) add((p) => `i.year <= ${p}::int`, f.yearTo);
    if (f.maxRuntime !== undefined) add((p) => `i.runtime <= ${p}::float8`, f.maxRuntime);
    if (f.minRating !== undefined) add((p) => `i.rating >= ${p}::float8`, f.minRating);
    return sql.join(' AND ');
  }
  async #hits(sql: (where: string) => string, filter: Filter, limit: number, values: unknown[]): Promise<Hit[]> {
    const where = this.#where(filter, values);
    const rows = await this.#db.run(`${sql(where)} ORDER BY score DESC, id LIMIT $${values.push(limit)}`, values);
    return rows.map((r) => ({ id: String(r['id']), score: Number(r['score']) }));
  }
  /**
   * Postgres ranks a common word as high as a rare one, which is poor for whole sentences. So each word is ranked by itself
   * and counts for how rare it is in the library.
   */
  async lexical(text: string, filter: Filter, limit: number): Promise<Hit[]> {
    const asked = [...new Set(words(text))].slice(0, 60);
    if (!asked.length) return [];
    return this.#hits((where) => `
      WITH q AS MATERIALIZED (SELECT DISTINCT to_tsquery('english', w) AS q FROM unnest($1::text[]) w WHERE numnode(plainto_tsquery('english', w)) > 0),
        rare AS MATERIALIZED (SELECT q, ln(1 + (SELECT count(*) FROM ${this.#s}.items)::float8 / (1 + (SELECT count(*) FROM ${this.#s}.items x WHERE x.ts @@ q.q))) AS worth FROM q)
      SELECT i.id, sum(worth * ts_rank('{0.1, 0.4, 0.6, 1}', i.ts, rare.q, 1)) AS score FROM ${this.#s}.items i JOIN rare ON i.ts @@ rare.q WHERE ${where} GROUP BY i.id`,
    filter, limit, [asked]);
  }
  async nearest(fingerprint: string, vector: readonly number[], filter: Filter, limit: number): Promise<Hit[]> {
    // The length is checked before the comparison, which fails on vectors of different lengths.
    return this.#hits((where) => `
      SELECT i.id, CASE WHEN vector_dims(v.v) = $3::int THEN 1 - (v.v <=> $2::vector) END AS score
      FROM ${this.#s}.vectors v JOIN ${this.#s}.items i USING (id) WHERE v.fingerprint = $1 AND vector_dims(v.v) = $3::int AND ${where}`,
    filter, limit, [fingerprint, `[${vector.join(',')}]`, vector.length]);
  }

  async getState(key: string): Promise<string | undefined> {
    const [r] = await this.#db.run(`SELECT value FROM ${this.#s}.state WHERE key = $1`, [key]);
    return r && String(r['value']);
  }
  async setState(key: string, value: string): Promise<void> {
    const set = (run: Run) => run(`INSERT INTO ${this.#s}.state VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [key, clean(value)]);
    const part = Object.hasOwn(WORKED_OUT, key) ? WORKED_OUT[key] : undefined;
    await (part ? this.#write(part, set) : set(this.#db.run));
  }
}
