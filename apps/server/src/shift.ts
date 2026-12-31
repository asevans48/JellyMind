import type { Look, Shared } from '@jellymind/store';

/** What a process is for. One that does both does the background work only while no other process does. */
export const ROLES = ['both', 'api', 'worker'] as const;
export type Role = (typeof ROLES)[number];

/** What the others changed is looked for this often, and whether somebody has to take over. */
const LOOK_MS = 2000;
/** After being told to stop, the work gets this long to end before the lock is given back. It cannot write any more after that. */
const END_MS = 1000;
/** Looks that fail before the log says so. One alone may be nothing. */
const FAILED = 3;

export interface ShiftOptions {
  shared: Shared;
  role: Role;
  /** This process, for the log of the others. */
  name: string;
  /** Does the background work until the signal, and resolves once nothing of it is under way any more. */
  work: (signal: AbortSignal) => Promise<void>;
  /** Reads what another process changed. */
  catchUp: (look: Look) => Promise<void>;
  log: (line: string) => void;
  lookMs?: number;
}
/** What `/v1/status` says about who does the background work. */
export interface ShiftStatus {
  role: Role;
  /** This process does it, and holds the lock for it. */
  working: boolean;
  worker?: { name: string; since: string } | undefined;
  /** Since when the database has not answered this process, so that the rest may be old. */
  silentSince?: string | undefined;
}

/**
 * Sees to it that one process of several does the background work, and that the others notice what it changed.
 *
 * Every two seconds each looks at a few numbers in the database. That is preferred to being told by Postgres (NOTIFY): a
 * message that is missed is lost, and this cannot miss anything, needs no connection of its own, and is hardly any work.
 */
export class Shift {
  readonly #o: ShiftOptions;
  readonly #every: number;
  readonly #closed = new AbortController();
  #last: Look | undefined;
  #failures = 0;
  #silentSince: number | undefined;
  #ahead = 0;
  #told = '';
  #job: { stop: AbortController; done: Promise<void> } | undefined;
  /** By a clock of this process that nobody sets. After this the lock may be somebody else's. */
  #until = 0;
  #timer: NodeJS.Timeout | undefined;
  #renewing: NodeJS.Timeout | undefined;
  #late: NodeJS.Timeout | undefined;
  #looking: Promise<void> | undefined;

  constructor(options: ShiftOptions) {
    this.#o = options;
    this.#every = options.lookMs ?? LOOK_MS;
    options.shared.lock.required();
  }
  /** Resolves once this process knows what is in the index, and works if it has to. Fails when the database does not answer. */
  async start(): Promise<void> {
    await this.#look();
    this.#later();
  }
  /** The time as the database has it, which is the same for every process. */
  now = (): Date => new Date(Date.now() + this.#ahead);

  status(): ShiftStatus {
    const worker = this.#last?.worker;
    return {
      role: this.#o.role, working: this.#job !== undefined && !this.#job.stop.signal.aborted, ...(worker?.holds ? { worker: { name: worker.name, since: worker.since } } : {}),
      ...(this.#silentSince === undefined ? {} : { silentSince: new Date(this.#silentSince).toISOString() }),
    };
  }

  #later(): void {
    if (this.#closed.signal.aborted) return;
    this.#timer = setTimeout(() => {
      this.#looking = this.#look().then(() => this.#answered(), (e: unknown) => this.#unanswered(e)).finally(() => this.#later());
    }, this.#every);
  }
  #answered(): void {
    if (this.#failures >= FAILED) this.#o.log('The database answers again');
    this.#failures = 0;
    this.#silentSince = undefined;
  }
  #unanswered(e: unknown): void {
    if (this.#closed.signal.aborted) return;
    this.#silentSince ??= Date.now();
    if (++this.#failures === FAILED) this.#o.log(`The database does not answer, so changes to the library are not noticed: ${(e as Error).message}`);
  }
  async #look(): Promise<void> {
    const { shared, role, name, catchUp, log } = this.#o;
    const from = Date.now();
    const now = (this.#last = await shared.look());
    this.#ahead = now.now - (from + Date.now()) / 2;
    if (this.#job) return;
    // Read before the work is taken over as well: this process goes on answering meanwhile.
    await catchUp(now);
    if (role !== 'api' && !this.#closed.signal.aborted && !now.worker?.holds) {
      const asked = performance.now();
      if (await shared.lock.take(name)) {
        if (this.#closed.signal.aborted) return shared.lock.leave();
        log(now.worker ? `This process does the background work from now on. ${now.worker.name} did it before` : 'This process does the background work');
        this.#told = name;
        this.#start(asked);
        this.#last = await shared.look();
        return;
      }
    }
    this.#tell(now.worker);
  }
  /** Says who does it, when that is somebody else than before. */
  #tell(worker: Look['worker']): void {
    // Its own, from before it stopped working. That runs out in a moment.
    if (worker?.holds && worker.mine) return;
    const who = worker?.holds ? worker.name : 'nobody';
    if (who === this.#told) return;
    this.#told = who;
    this.#o.log(who !== 'nobody' ? `The background work is done by ${who}` : this.#o.role === 'api'
      ? 'Nobody does the background work at the moment, so changes to the library are not noticed. It needs a process with JELLYMIND_SERVER_ROLE=worker or both' : 'Nobody does the background work at the moment');
  }

  #start(asked: number): void {
    const { shared: { lock }, work, log } = this.#o;
    const stop = new AbortController();
    this.#until = asked + lock.forMs * 0.75;
    stop.signal.addEventListener('abort', () => {
      clearTimeout(this.#late);
      clearTimeout(this.#renewing);
    }, { once: true });
    const done = work(stop.signal).catch((e: unknown) => log(`The background work ended: ${(e as Error).message}`)).then(() => {
      // Only now may this process take the lock again: what was under way before must not count as part of the new turn.
      this.#job = undefined;
      // It ended by itself, so somebody else may try.
      if (stop.signal.aborted) return;
      stop.abort();
      void lock.leave().catch(() => {});
    });
    this.#job = { stop, done };
    this.#renew(stop);
  }
  /**
   * The lock is kept for as long as the work goes on. When the database does not answer, this process stops well before
   * the lock runs out, so that it has stopped when another one starts.
   */
  #renew(stop: AbortController): void {
    const { shared: { lock }, log } = this.#o;
    const lost = (why: string) => {
      if (stop.signal.aborted) return;
      log(`This process does not do the background work any more: ${why}`);
      this.#told = '';
      stop.abort();
    };
    this.#late = setTimeout(() => lost('the database has not answered for too long'), Math.max(0, this.#until - performance.now()));
    this.#renewing = setTimeout(() => {
      const asked = performance.now();
      lock.renew().then((kept) => {
        if (kept) this.#until = asked + lock.forMs * 0.75;
        else lost('another one has taken over');
      }, () => {}).finally(() => {
        if (stop.signal.aborted) return;
        clearTimeout(this.#late);
        this.#renew(stop);
      });
    }, lock.forMs / 4);
  }

  /** Gives the lock back, so that another process can go on at once. */
  async close(): Promise<void> {
    this.#closed.abort();
    clearTimeout(this.#timer);
    const job = this.#job;
    job?.stop.abort();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all([job?.done, this.#looking]), new Promise((r) => (timer = setTimeout(r, END_MS)))]);
    clearTimeout(timer);
    // Without an answer it runs out by itself.
    await this.#o.shared.lock.leave().catch(() => {});
  }
}
