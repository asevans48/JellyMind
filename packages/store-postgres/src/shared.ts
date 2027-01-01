import { randomUUID } from 'node:crypto';
import { LockLost, type IndexItem, type ItemType, type Look, type Part, type Shared, type WorkerLock } from '@jellymind/store';
import type { Database, Run } from './index.ts';

/** Renewed every few seconds, so this survives two that fail. */
const LOCK_MS = 20_000;
/** A connection that went quiet in the middle of a write holds up whoever takes over, so the database ends it well before that. */
const QUIET_MS = 10_000;

export async function createSharing(run: Run, schema: string): Promise<void> {
  // The term is unique, so that taking the lock waits for writes of the one before, and renewing it does not: see `check`.
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.worker (
    one boolean PRIMARY KEY CHECK (one), term bigint NOT NULL UNIQUE, holder text NOT NULL, name text NOT NULL, since timestamptz NOT NULL, until timestamptz NOT NULL)`);
  // The row is there before anybody asks for the lock. Were it made by the first to ask, several that start at the same moment
  // would all try, and the two unique columns let only one of them off without an error. Here they come one after another.
  await run(`INSERT INTO ${schema}.worker SELECT true, 0, '', '', '-infinity', '-infinity' WHERE NOT EXISTS (SELECT 1 FROM ${schema}.worker)`);
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.versions (part text PRIMARY KEY, version bigint NOT NULL)`);
}

/** One row that runs out. All times are the database's own. */
export class PostgresLock implements WorkerLock {
  readonly #run: Run;
  readonly #t: string;
  /** Another one after each start, so that a process never takes itself for the one before it. */
  readonly #me = randomUUID();
  /** Goes up each time the lock is taken, from 0 for never. Undefined while this process does not have it. */
  #term: string | undefined;
  #required = false;
  readonly forMs: number;

  /** `run` should not have to wait for the work itself. */
  constructor(run: Run, schema: string, forMs = LOCK_MS) {
    this.#run = run;
    this.#t = `${schema}.worker`;
    this.forMs = forMs;
  }
  /** Tells this process from every other. */
  get me(): string {
    return this.#me;
  }
  required(): void {
    this.#required = true;
  }
  async take(name: string): Promise<boolean> {
    this.#required = true;
    // One that is this process's own already was taken by a question whose answer never came.
    const [r] = await this.#run(
      `UPDATE ${this.#t} SET term = term + 1, holder = $1, name = $2, since = clock_timestamp(), until = clock_timestamp() + $3::int * interval '1 ms'
       WHERE until < clock_timestamp() OR holder = $1 RETURNING term`, [this.#me, name, this.forMs]);
    this.#term = r && String(r['term']);
    return r !== undefined;
  }
  async renew(): Promise<boolean> {
    if (this.#term === undefined) return false;
    const mine = this.#term;
    // Also when it ran out, as long as nobody took it.
    const rows = await this.#run(
      `UPDATE ${this.#t} SET until = clock_timestamp() + $1::int * interval '1 ms' WHERE term = $2 AND holder = $3 RETURNING term`, [this.forMs, mine, this.#me]);
    if (!rows.length && this.#term === mine) this.#term = undefined;
    return rows.length > 0;
  }
  async leave(): Promise<void> {
    const mine = this.#term;
    this.#term = undefined;
    if (mine !== undefined) await this.#run(`UPDATE ${this.#t} SET until = '-infinity', holder = '' WHERE term = $1 AND holder = $2`, [mine, this.#me]);
  }

  /**
   * First of all in every write to the index. Until that is done, nobody can take the lock: this holds on to the term,
   * which taking it changes. And once somebody has taken it, the term is another one and nothing is written.
   */
  async check(run: Run): Promise<void> {
    if (!this.#required) return;
    if (this.#term === undefined) throw new LockLost();
    await run(`SET LOCAL idle_in_transaction_session_timeout = ${QUIET_MS}`);
    if (!(await run(`SELECT 1 FROM ${this.#t} WHERE term = $1 AND holder = $2 FOR KEY SHARE`, [this.#term, this.#me])).length) throw new LockLost();
  }
}

export class PostgresShared implements Shared {
  readonly #db: Database;
  readonly #quick: Run;
  readonly #s: string;
  readonly lock: PostgresLock;
  constructor(db: Database, quick: Run, schema: string, lockMs?: number) {
    this.#db = db;
    this.#quick = quick;
    this.#s = schema;
    this.lock = new PostgresLock(quick, schema, lockMs);
  }

  /** The new number of a part, in the same transaction as the change itself. So whoever reads the number can read the change. */
  async changed(run: Run, part: Part): Promise<number> {
    const [r] = await run(`INSERT INTO ${this.#s}.versions AS v VALUES ($1, 1) ON CONFLICT (part) DO UPDATE SET version = v.version + 1 RETURNING version`, [part]);
    return Number(r?.['version']);
  }
  async look(): Promise<Look> {
    const [r] = await this.#quick(
      `SELECT extract(epoch FROM clock_timestamp()) * 1000 AS now, (SELECT json_object_agg(part, version) FROM ${this.#s}.versions) AS versions,
         (SELECT json_build_object('name', name, 'holds', until > clock_timestamp(), 'mine', holder = $1, 'since', to_char(since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM ${this.#s}.worker WHERE term > 0) AS worker`, [this.lock.me]);
    const worker = r?.['worker'] as Look['worker'] | null;
    return { now: Number(r?.['now']), versions: { items: 0, vectors: 0, themes: 0, genres: 0, ...(r?.['versions'] as Partial<Look['versions']> | null) }, ...(worker ? { worker } : {}) };
  }
  async items(ids: readonly string[]): Promise<{ item: IndexItem; hash: string }[]> {
    return (await this.#db.run(`SELECT item, hash FROM ${this.#s}.items WHERE id = ANY($1::text[])`, [ids])).map((r) => ({ item: r['item'] as IndexItem, hash: String(r['hash']) }));
  }
  async vectorsSince(fingerprint: string, types: readonly ItemType[], version: number): Promise<Map<string, number[]>> {
    const rows = await this.#db.run(
      `SELECT v.id, v.v::text AS v FROM ${this.#s}.vectors v JOIN ${this.#s}.items i USING (id) WHERE v.fingerprint = $1 AND i.type = ANY($2::text[]) AND v.written > $3 ORDER BY v.id`,
      [fingerprint, types, version]);
    return new Map(rows.map((r) => [String(r['id']), JSON.parse(String(r['v'])) as number[]]));
  }
}
