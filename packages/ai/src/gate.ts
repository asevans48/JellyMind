import { createHash, randomUUID } from 'node:crypto';
import { availableParallelism, freemem } from 'node:os';
import type { Places, SearchStore } from '@jellymind/store';
import { measure } from './measure.ts';
import { Pace } from './pace.ts';
import { AiError } from './provider.ts';
import { placesFor, refused, timedOut, type Machine, type Resource, type Seen } from './resource.ts';

const MINUTE = 60_000;
/** What is asked of a model, and the longest it waits for its turn. Nobody waits for background work. */
const KINDS = {
  question: { longest: 8000, background: false },
  /** The search goes on without its meaning after this. */
  query: { longest: 2000, background: false },
  speech: { longest: 5000, background: false },
  documents: { longest: 10 * MINUTE, background: true },
  genres: { longest: 10 * MINUTE, background: true },
  theme: { longest: 10 * MINUTE, background: true },
};
export type Kind = keyof typeof KINDS;

export interface Turn {
  kind: Kind;
  /** Viewers take turns. */
  viewer?: string | undefined;
  signal?: AbortSignal | undefined;
}
/** How a model's queue stands, for people to read. */
export interface QueueStatus {
  name: string;
  job: Resource['job'];
  limit: number;
  /** From the settings, measured or learned from its answers, a safe guess, or worked out from this machine. */
  how: 'set' | 'measured' | 'assumed' | 'machine';
  /** In this process. */
  running: number;
  waiting: number;
  /** The server asked to be left alone until then. */
  pausedUntil?: string;
}
export interface GateOptions {
  /** Shared with other processes. Without it this process has all the places. */
  places?: Places | undefined;
  /** Where measurements are kept. */
  state?: Pick<SearchStore, 'getState' | 'setState'> | undefined;
  waits?: Partial<Record<Kind, number>>;
  machine?: () => Machine;
  now?: () => number;
  /** Runs `f` later, and answers how to call that off. */
  after?: (ms: number, f: () => void, idle?: boolean) => () => void;
}

/** Until it is known what a server of the owner's can take. One viewer's request always finds a place beside background work. */
const OWN = 2;
const HOSTED = 4;
/** Following the answers never goes above this. */
const MOST = 16;
const LONGEST_PAUSE = 60 * MINUTE;
/** A measurement counts for this long, unless the server's models change. */
const KEEP_MS = 7 * 24 * 60 * MINUTE;
const LOOK_AGAIN_MS = 24 * 60 * MINUTE;
const MEASURE_MS = 2 * MINUTE;
/** Places held by others are looked at again this often. */
const POLL_MS = 200;
const RENEW_MS = 10_000;

const busy = () => new AiError('busy', 'The model is busy');
const later: NonNullable<GateOptions['after']> = (ms, f, idle) => {
  const timer = setTimeout(f, ms);
  if (idle) timer.unref();
  return () => clearTimeout(timer);
};

/** Every request to a model waits here for its turn, so a model never gets more at once than it can take. */
export class Gate {
  readonly #lines = new Map<string, Line>();
  readonly #tools: Tools;
  /** Something about the queues changed. */
  onChange: (() => void) | undefined;

  constructor(options: GateOptions = {}) {
    this.#tools = {
      places: options.places, state: options.state, now: options.now ?? Date.now, after: options.after ?? later,
      longest: (kind) => options.waits?.[kind] ?? KINDS[kind].longest,
      machine: options.machine ?? (() => ({ cores: availableParallelism(), free: freemem() })),
      closed: new AbortController(), hurried: false, changed: () => this.onChange?.(), measured: Promise.resolve(),
    };
  }
  /** Starts finding out what a model can take. Nothing waits for that. */
  know(resources: readonly Resource[]): void {
    for (const r of resources) this.#line(r);
  }
  #line(resource: Resource): Line {
    let line = this.#lines.get(resource.key);
    if (!line) {
      line = new Line(resource, this.#tools);
      this.#lines.set(resource.key, line);
    }
    return line;
  }
  /** Does the work when it is its turn. Fails with a `busy` AiError when that takes too long. */
  async run<T>(resource: Resource, turn: Turn, work: (seen: Seen) => Promise<T>): Promise<T> {
    turn.signal?.throwIfAborted();
    if (this.#tools.closed.signal.aborted) throw busy();
    return this.#line(resource).run(turn, work);
  }
  status(): QueueStatus[] {
    return [...this.#lines.values()].map((l) => l.status());
  }
  /** What has its turn is finished. Nobody waits for one at another machine any more. */
  hurry(): void {
    this.#tools.hurried = true;
    for (const l of this.#lines.values()) l.hurry();
  }
  /** Ends all waiting, and gives shared places back once what is running has stopped. */
  async close(): Promise<void> {
    this.#tools.closed.abort();
    await Promise.all([...this.#lines.values()].map((l) => l.close()));
  }
}

interface Tools extends Required<Pick<GateOptions, 'now' | 'after' | 'machine'>>, Pick<GateOptions, 'places' | 'state'> {
  longest(kind: Kind): number;
  closed: AbortController;
  hurried: boolean;
  changed(): void;
  /** One model is measured at a time: they may be on the same machine. */
  measured: Promise<unknown>;
}
interface Job { kind: Kind; viewer: string; until: number; go(place: Place): void; no(e: unknown): void }
interface Place { running: number; free(): void }

/** The queue for one model. */
class Line {
  readonly #r: Resource;
  readonly #t: Tools;
  #pace: Pace;
  #how: QueueStatus['how'];
  #running = 0;
  /** Of those, the ones a viewer is waiting for. */
  #forViewers = 0;
  readonly #waiting: Job[] = [];
  /** When each viewer last had a turn, oldest first. */
  readonly #turns = new Map<string, number>();
  #turn = 0;
  #pausedUntil = 0;
  #refusals = 0;
  #wake: (() => void) | undefined;
  #poll: (() => void) | undefined;
  /** Background work stands still while this waits for the house to be empty. */
  #whenEmpty: (() => void) | undefined;
  #measuring: AbortController | undefined;
  /** This process's turn among the others. */
  #ticket: string | undefined;
  #asking = false;
  #again = false;
  readonly #leaving = new Set<Promise<unknown>>();
  #whenDone: (() => void) | undefined;

  constructor(resource: Resource, tools: Tools) {
    this.#r = resource;
    this.#t = tools;
    this.#how = resource.set ? 'set' : resource.at === 'here' ? 'machine' : 'assumed';
    this.#pace = new Pace(resource.at === 'hosted' ? HOSTED : OWN, MOST, tools.now());
    if (resource.at === 'own' && !resource.set && resource.probe) void this.#learn().catch(() => {});
  }

  get #limit(): number {
    // Asked again each time, since other programs on this machine come and go.
    return this.#r.set ?? (this.#r.at === 'here' ? placesFor(this.#t.machine()) : this.#pace.limit);
  }
  get #shared(): Places | undefined {
    return this.#r.at === 'here' ? undefined : this.#t.places;
  }
  status(): QueueStatus {
    return {
      name: this.#r.name, job: this.#r.job, limit: this.#limit, how: this.#how, running: this.#running, waiting: this.#waiting.length,
      ...(this.#pausedUntil > this.#t.now() ? { pausedUntil: new Date(this.#pausedUntil).toISOString() } : {}),
    };
  }

  async run<T>({ kind, viewer = '', signal }: Turn, work: (seen: Seen) => Promise<T>): Promise<T> {
    const place = await this.#place(kind, viewer, signal);
    const doing = (async () => {
      const from = this.#t.now();
      let tokens: number | undefined;
      try {
        signal?.throwIfAborted();
        const out = await work((a) => {
          tokens = a.tokens ?? tokens;
          if (a.pauseMs) this.#pause(a.pauseMs);
        });
        this.#refusals = 0;
        this.#follow(() => this.#pace.answered({ kind, running: place.running, ms: this.#t.now() - from, tokens, wanted: this.#waiting.length > 0 }, this.#t.now()));
        return out;
      } catch (e) {
        if (!signal?.aborted) this.#failed(e);
        throw e;
      } finally {
        place.free();
      }
    })();
    if (!signal) return doing;
    // The caller goes on at once. The place is only free when the work has really stopped.
    return new Promise<T>((ok, no) => {
      const stop = () => no(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      doing.then(ok, no).finally(() => signal.removeEventListener('abort', stop));
    });
  }

  #place(kind: Kind, viewer: string, signal: AbortSignal | undefined): Promise<Place> {
    const longest = this.#t.longest(kind);
    const until = this.#t.now() + longest;
    return new Promise((ok, no) => {
      if (this.#pausedUntil > until) return no(busy());
      const done = () => {
        this.#waiting.splice(this.#waiting.indexOf(job), 1);
        callOff();
        signal?.removeEventListener('abort', stop);
        this.#t.changed();
      };
      const job: Job = {
        kind, viewer, until,
        go: (place) => {
          done();
          ok(place);
        },
        no: (e) => {
          done();
          no(e);
          this.#next();
        },
      };
      const stop = () => job.no(signal?.reason);
      const callOff = this.#t.after(longest, () => job.no(busy()));
      signal?.addEventListener('abort', stop, { once: true });
      this.#waiting.push(job);
      if (!KINDS[kind].background) this.#measuring?.abort();
      this.#next();
      if (this.#t.hurried) this.hurry();
      if (this.#waiting.includes(job)) this.#t.changed();
    });
  }

  // ---- Whose turn it is ----

  /** Undefined when nobody may start now. Otherwise whether it is background work's turn. */
  #whose(): boolean | undefined {
    if (this.#pausedUntil > this.#t.now() || this.#t.closed.signal.aborted) return undefined;
    if (this.#waiting.some((j) => !KINDS[j.kind].background)) return false;
    if (!this.#waiting.length || this.#whenEmpty || this.#measuring) return undefined;
    // On this machine a viewer's request gets the processor to itself.
    return this.#r.at === 'here' && this.#forViewers ? undefined : true;
  }
  /** Background work leaves the last place free, when there is more than one. */
  #most(background: boolean): number {
    return background ? Math.max(1, this.#limit - 1) : this.#limit;
  }
  #pick(background: boolean): Job {
    const jobs = this.#waiting.filter((j) => KINDS[j.kind].background === background);
    const last = (j: Job) => this.#turns.get(j.viewer) ?? -1;
    return jobs.reduce((a, b) => (background || last(a) <= last(b) ? a : b));
  }
  #start(background: boolean, running: number, ticket?: string): void {
    const job = this.#pick(background);
    if (!background) {
      this.#turns.delete(job.viewer);
      this.#turns.set(job.viewer, this.#turn++);
      const oldest = this.#turns.keys().next().value;
      if (this.#turns.size > 1000 && oldest !== undefined) this.#turns.delete(oldest);
    }
    this.#running++;
    if (!background) this.#forViewers++;
    let callOff = () => {};
    let kept: Promise<void> | undefined;
    const renew = () => {
      callOff = this.#t.after(RENEW_MS, () => {
        kept = this.#shared?.keep(this.#r.key, ticket as string).catch(() => {});
        renew();
      });
    };
    if (ticket) renew();
    job.go({
      running,
      free: () => {
        this.#running--;
        if (!background) this.#forViewers--;
        callOff();
        if (ticket) this.#leave(ticket, kept);
        this.#next();
        if (!this.#running) this.#whenDone?.();
      },
    });
  }
  /** After the last renewal, which would otherwise bring the place back. */
  #leave(ticket: string, kept?: Promise<void>): void {
    const gone = (async () => {
      await kept;
      await this.#shared?.leave(ticket).catch(() => {});
    })();
    this.#leaving.add(gone);
    void gone.then(() => {
      this.#leaving.delete(gone);
      this.#next();
    });
  }

  #next(): void {
    if (this.#shared) void this.#nextShared();
    else {
      for (let bg = this.#whose(); bg !== undefined && this.#running < this.#most(bg); bg = this.#whose()) this.#start(bg, this.#running + 1);
    }
    if (this.#whenEmpty && !this.#running && !this.#waiting.some((j) => !KINDS[j.kind].background)) this.#whenEmpty();
  }
  /** The same with places other processes use too. The job is chosen once there is a place for it. */
  async #nextShared(): Promise<void> {
    const places = this.#shared as Places;
    this.#again = true;
    if (this.#asking) return;
    this.#asking = true;
    while (this.#again) {
      this.#again = false;
      const bg = this.#whose();
      if (bg === undefined) {
        if (this.#ticket) this.#leave(this.#ticket);
        this.#ticket = undefined;
        continue;
      }
      const ticket = (this.#ticket ??= randomUUID());
      const most = this.#most(bg);
      let taken: number | undefined;
      try {
        taken = await places.take(this.#r.key, ticket, most, bg);
      } catch {
        // Without the database this process counts alone.
        taken = this.#running < most ? this.#running + 1 : undefined;
      }
      if (taken === undefined) {
        this.#poll?.();
        this.#poll = this.#t.after(POLL_MS, () => this.#next());
        continue;
      }
      this.#ticket = undefined;
      this.#again = true;
      const now = this.#whose();
      // The place was meant for a viewer who is gone. Background work may not have the last one.
      if (now === undefined || (now && !bg)) this.#leave(ticket);
      else this.#start(now, taken, ticket);
    }
    this.#asking = false;
  }

  // ---- What the answers say ----

  #follow(change: () => void): void {
    if (this.#r.set || this.#r.at === 'here') return;
    const before = this.#pace.limit;
    change();
    if (this.#pace.limit === before) return;
    this.#how = 'measured';
    this.#t.changed();
  }
  #failed(e: unknown): void {
    const now = this.#t.now();
    if (refused(e)) {
      const asked = (e as AiError).retryMs;
      // Several refused together count once.
      if (asked !== undefined) this.#pause(asked);
      else if (now >= this.#pausedUntil) this.#pause(1000 * 2 ** Math.min(6, this.#refusals++));
    }
    if (refused(e) || timedOut(e)) this.#follow(() => this.#pace.tooMuch(now));
  }
  #pause(ms: number): void {
    const until = this.#t.now() + Math.min(ms, LONGEST_PAUSE);
    if (until <= this.#pausedUntil) return;
    this.#pausedUntil = until;
    this.#wake?.();
    this.#wake = this.#t.after(until - this.#t.now(), () => this.#next());
    // Waiting on would only be longer.
    for (const j of this.#waiting.filter((w) => w.until < until)) j.no(busy());
    this.#t.changed();
  }

  // ---- Finding out what it can take ----

  /** What was measured before counts at once. The server's models are looked at each day. */
  async #learn(): Promise<void> {
    const { closed: { signal }, state, now } = this.#t;
    const key = `ai-capacity:${this.#r.key}`;
    let used: number | undefined;
    let wait = MINUTE;
    while (!signal.aborted) {
      const kept = JSON.parse((await state?.getState(key).catch(() => undefined)) ?? 'null') as { limit: number; models: string; at: number } | null;
      if (kept && kept.at !== used) {
        used = kept.at;
        this.#use(kept.limit);
      }
      const names = await this.#r.models?.().catch(() => undefined);
      const models = names && createHash('sha256').update(JSON.stringify(names.toSorted())).digest('hex').slice(0, 16);
      if (signal.aborted) return;
      if (models && kept?.models === models && now() - kept.at < KEEP_MS) {
        await this.#sleep(LOOK_AGAIN_MS);
        continue;
      }
      const limit = models ? await this.#measure() : undefined;
      if (limit && models) {
        used = now();
        this.#use(limit);
        wait = MINUTE;
        await state?.setState(key, JSON.stringify({ limit, models, at: used })).catch(() => {});
      }
      await this.#sleep(limit ? LOOK_AGAIN_MS : wait);
      if (!limit) wait = Math.min(60 * MINUTE, wait * 2);
    }
  }
  #use(limit: number): void {
    this.#pace = new Pace(limit, MOST, this.#t.now());
    this.#how = 'measured';
    this.#next();
    this.#t.changed();
  }
  #sleep(ms: number): Promise<void> {
    const { closed: { signal }, after } = this.#t;
    return new Promise((done) => {
      const end = () => {
        callOff();
        signal.removeEventListener('abort', end);
        done();
      };
      const callOff = after(ms, end, true);
      signal.addEventListener('abort', end);
    });
  }
  /** Undefined when somebody needed the server meanwhile, or it did not answer. */
  #measure(): Promise<number | undefined> {
    const turn = this.#t.measured.then(() => this.#measureNow()).catch(() => undefined);
    this.#t.measured = turn;
    return turn;
  }
  async #measureNow(): Promise<number | undefined> {
    const { closed, after } = this.#t;
    if (closed.signal.aborted) return undefined;
    // Background work makes way for a minute at most.
    const empty = await new Promise<boolean>((done) => {
      const end = (yes: boolean) => () => {
        this.#whenEmpty = undefined;
        callOff();
        closed.signal.removeEventListener('abort', no);
        if (yes) this.#measuring = new AbortController();
        done(yes);
      };
      const no = end(false);
      const callOff = after(MINUTE, no, true);
      closed.signal.addEventListener('abort', no);
      this.#whenEmpty = end(true);
      this.#next();
    });
    const stop = this.#measuring;
    if (!empty || !stop) {
      this.#next();
      return undefined;
    }
    const ticket = randomUUID();
    const callOff = after(MEASURE_MS, () => stop.abort(), true);
    try {
      // Only when no other process is asking it anything, measuring included.
      if (this.#shared && !(await this.#shared.take(this.#r.key, ticket, 1, true))) return undefined;
      const probe = this.#r.probe as NonNullable<Resource['probe']>;
      return (await measure((n, signal) => probe(n, signal), { signal: AbortSignal.any([stop.signal, closed.signal]), now: this.#t.now }))?.limit;
    } finally {
      callOff();
      if (this.#shared) this.#leave(ticket);
      this.#measuring = undefined;
      this.#next();
    }
  }

  hurry(): void {
    if (this.#r.at !== 'here') while (this.#waiting[0]) this.#waiting[0].no(busy());
  }
  async close(): Promise<void> {
    this.#wake?.();
    this.#poll?.();
    while (this.#waiting[0]) this.#waiting[0].no(busy());
    if (!this.#shared) return;
    // A measurement holds a place too.
    await this.#t.measured;
    // A place that is not given back would be missed for half a minute by whoever starts next.
    if (this.#running) {
      await new Promise<void>((done) => {
        this.#whenDone = done;
        this.#t.after(2000, done, true);
      });
    }
    await Promise.all(this.#leaving);
  }
}
