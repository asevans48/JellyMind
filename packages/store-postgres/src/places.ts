import type { Places } from '@jellymind/store';
import type { Database, Run } from './index.ts';

/** A running job renews its place every 10 seconds, so this survives two that fail. */
const PLACE_MS = 30_000;
/** Whoever waits asks several times a second. One that stopped asking must not hold up the others. */
const TURN_MS = 2000;

export async function createPlaces(run: Run, schema: string): Promise<void> {
  await run(`CREATE TABLE IF NOT EXISTS ${schema}.places (
    ticket text PRIMARY KEY, resource text NOT NULL, taken boolean NOT NULL, background boolean NOT NULL, since timestamptz NOT NULL, until timestamptz NOT NULL)`);
}

/** Places as rows that run out. All times are the database's own, since the processes' clocks may differ. */
export class PostgresPlaces implements Places {
  readonly #db: Database;
  readonly #s: string;
  readonly #placeMs: number;

  constructor(db: Database, schema: string, placeMs = PLACE_MS) {
    this.#db = db;
    this.#s = schema;
    this.#placeMs = placeMs;
  }

  take(resource: string, ticket: string, most: number, background: boolean): Promise<number | undefined> {
    const until = `clock_timestamp() + $1::int * interval '1 ms'`;
    return this.#db.transaction(async (run) => {
      // One at a time for each model, or two could both see the last place.
      await run('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${this.#s} ${resource}`]);
      await run(`DELETE FROM ${this.#s}.places WHERE resource = $1 AND until < clock_timestamp()`, [resource]);
      await run(
        `INSERT INTO ${this.#s}.places (until, ticket, resource, background, taken, since) VALUES (${until}, $2, $3, $4, false, clock_timestamp())
         ON CONFLICT (ticket) DO UPDATE SET until = excluded.until, background = excluded.background`, [TURN_MS, ticket, resource, background],
      );
      const [r] = await run(
        `SELECT count(*) FILTER (WHERE p.taken) AS taken, count(*) FILTER (WHERE NOT p.taken AND (p.background, p.since, p.ticket) < (me.background, me.since, me.ticket)) AS ahead
         FROM ${this.#s}.places p, (SELECT * FROM ${this.#s}.places WHERE ticket = $2) me WHERE p.resource = $1`, [resource, ticket],
      );
      const taken = Number(r?.['taken']);
      if (taken + Number(r?.['ahead']) >= most) return undefined;
      await run(`UPDATE ${this.#s}.places SET taken = true, until = ${until} WHERE ticket = $2`, [this.#placeMs, ticket]);
      return taken + 1;
    });
  }
  async keep(resource: string, ticket: string): Promise<void> {
    // It may have run out while the machine slept. The work goes on, so it counts again.
    await this.#db.run(
      `INSERT INTO ${this.#s}.places (until, ticket, resource, background, taken, since) VALUES (clock_timestamp() + $1::int * interval '1 ms', $2, $3, false, true, clock_timestamp())
       ON CONFLICT (ticket) DO UPDATE SET until = excluded.until`, [this.#placeMs, ticket, resource],
    );
  }
  async leave(ticket: string): Promise<void> {
    await this.#db.run(`DELETE FROM ${this.#s}.places WHERE ticket = $1`, [ticket]);
  }
}
