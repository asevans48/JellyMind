/** This many answers from a full house before anything is concluded from their speed. */
const WINDOW = 12;
/** Times the usual pace. */
const SLOW = 2;
const FAST = 1.25;
/** One place more has to give this part of what it would at best, or it is taken away again. */
const WORTH = 0.5;
/** Answers that were on their way when the limit went down say nothing new. */
const SETTLE_MS = 10_000;
const TRY_MS = 5 * 60_000;
const TRY_MOST_MS = 60 * 60_000;
/** The usual pace gives way this much with every window, so a lasting change becomes the usual. */
const DRIFT = 1.03;

export interface Timing {
  /** Only answers to the same kind of question are compared. */
  kind: string;
  /** With this one, when it started. */
  running: number;
  ms: number;
  tokens?: number | undefined;
  /** Somebody was waiting for a place. */
  wanted: boolean;
}

/** Follows what a server can take from how it answers. One step at a time, and slowly upwards. */
export class Pace {
  limit: number;
  readonly #most: number;
  readonly #usual = new Map<string, Map<number, number>>();
  readonly #window = new Map<string, { paces: number[]; wanted: boolean }>();
  /** The place added last, until it has shown its worth. */
  #trial: { kind: string; before: number } | undefined;
  #tryMs = TRY_MS;
  #tryAfter: number;
  #settled = -Infinity;

  constructor(limit: number, most: number, now: number) {
    this.limit = limit;
    this.#most = most;
    this.#tryAfter = now + TRY_MS;
  }

  /** Refused, or not answered in time. */
  tooMuch(now: number): void {
    if (now >= this.#settled) this.#down(now);
  }
  answered({ kind, running, ms, tokens, wanted }: Timing, now: number): void {
    if (running !== this.limit || now < this.#settled) return;
    const w = this.#window.get(kind) ?? { paces: [], wanted: true };
    this.#window.set(kind, w);
    w.paces.push(tokens ? ms / tokens : ms);
    w.wanted &&= wanted;
    if (w.paces.length < WINDOW) return;
    this.#window.delete(kind);
    const pace = Math.max(0.001, w.paces.toSorted((a, b) => a - b)[WINDOW / 2] ?? 0);

    const usual = this.#usual.get(kind) ?? new Map<number, number>();
    this.#usual.set(kind, usual);
    // With fewer at once it should be no slower than with more.
    const known = Math.min(...[...usual].flatMap(([at, p]) => (at >= this.limit ? [p] : [])));
    for (const [at, p] of usual) usual.set(at, p * DRIFT);
    usual.set(this.limit, Math.min(pace, usual.get(this.limit) ?? Infinity));

    if (this.#trial?.kind === kind) {
      const { before } = this.#trial;
      this.#trial = undefined;
      const places = this.limit - 1;
      if (this.limit / pace < (places / before) * (1 + WORTH / places)) return this.#down(now);
      this.#tryMs = TRY_MS;
    } else if (pace > known * SLOW) return this.#down(now);
    if (!this.#trial && w.wanted && pace <= known * FAST && now >= this.#tryAfter && this.limit < this.#most) {
      this.#trial = { kind, before: Math.min(pace, known) };
      this.limit++;
      this.#window.clear();
      this.#tryAfter = now + this.#tryMs;
    }
  }
  /** Every step down makes the next try later, up to an hour, so it does not go back and forth. */
  #down(now: number): void {
    this.limit = Math.max(1, this.limit - 1);
    this.#trial = undefined;
    this.#window.clear();
    this.#settled = now + SETTLE_MS;
    this.#tryMs = Math.min(TRY_MOST_MS, this.#tryMs * 2);
    this.#tryAfter = now + this.#tryMs;
  }
}
