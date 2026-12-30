/** What was measured, and how it is said. */

/** The smallest value that at least this share of all are at or below. */
export function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
export interface Times { count: number; median: number; p95: number; p99: number; worst: number }
export function timesOf(all: readonly number[]): Times {
  const sorted = all.toSorted((a, b) => a - b).map((x) => Math.round(x * 10) / 10);
  return { count: sorted.length, median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99), worst: sorted.at(-1) ?? 0 };
}

/** The server said it had no room. */
export class Busy extends Error {}
export class Failed extends Error {}
/** Asked after the server was told to stop, so nobody owed it an answer. */
export class TooLate extends Error {}

export interface Sample { kind: string; from: number; ms: number }
export class Recorder {
  readonly samples: Sample[] = [];
  readonly busy = new Map<string, number>();
  readonly failed = new Map<string, number>();
  requests = 0;
  /** When the server was told to stop. */
  closedAt: number | undefined;
  tooLate = 0;
  /** Searches that went by words alone, because the model that reads them was too busy. */
  wordsOnly = 0;
  /** Questions the language model had no time for. */
  unanswered = 0;
  /** Titles shown to a viewer who may not see them. */
  forbidden = 0;
  /** Changes that were confirmed and are not there, or are there and were taken away. */
  lost = 0;

  /** One thing a viewer waits for, which may be several requests. Undefined when it failed. */
  async time<T>(kind: string, f: () => Promise<T>): Promise<T | undefined> {
    const from = performance.now();
    try {
      const out = await f();
      this.samples.push({ kind, from, ms: performance.now() - from });
      return out;
    } catch (e) {
      if (e instanceof TooLate) {
        this.tooLate++;
        return undefined;
      }
      const [to, key] = e instanceof Busy ? [this.busy, kind] : [this.failed, `${kind}: ${(e as Error).message}`];
      to.set(key, (to.get(key) ?? 0) + 1);
      return undefined;
    }
  }
  kinds(): Record<string, Times> {
    return Object.fromEntries([...Map.groupBy(this.samples, (s) => s.kind)].toSorted(([a], [b]) => a.localeCompare(b)).map(([k, all]) => [k, timesOf(all.map((s) => s.ms))]));
  }
}
const sum = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

export interface Load {
  /** Bytes. The most there were at once, as the system counts them. */
  peakMemory: number;
  /** Bytes, as `/v1/status` says at the end. */
  memory: number;
  heap: number;
  /** How many processors were busy on average, from the time in `/v1/status`. 1 is one of them all the time. */
  processors: number;
  /** The same from the system's count, where it has one. */
  processorsBySystem?: number | undefined;
}
export interface Step {
  name: string;
  viewers: number;
  seconds: number;
  requests: number;
  perSecond: number;
  kinds: Record<string, Times>;
  busy: Record<string, number>;
  failed: Record<string, number>;
  wordsOnly: number;
  unanswered: number;
  forbidden: number;
  lost: number;
  load: Load;
  /** Plain searches from 10 seconds after the start, when everybody has opened the app. */
  searchLater?: Times | undefined;
  /** How late this test itself was, in milliseconds. Times are not to be trusted when it is much. */
  late: { p99: number; worst: number };
}
export const stepOf = (name: string, viewers: number, seconds: number, r: Recorder, load: Load, late: Step['late']): Step => ({
  name, viewers, seconds: Math.round(seconds * 10) / 10, requests: r.requests, perSecond: Math.round((r.requests / seconds) * 10) / 10, kinds: r.kinds(), busy: Object.fromEntries(r.busy), failed: Object.fromEntries(r.failed),
  wordsOnly: r.wordsOnly, unanswered: r.unanswered, forbidden: r.forbidden, lost: r.lost, load, late,
});
export const failuresIn = (s: Pick<Step, 'failed' | 'forbidden' | 'lost'>): number => sum(new Map(Object.entries(s.failed))) + s.forbidden + s.lost;

export const SEARCH = 'plain search';
/** Who waits for an answer notices beyond these. In milliseconds, for 95 of 100. */
export const LIMITS = { [SEARCH]: 300, other: 1000 };
const FOR_THE_MODEL = new Set(['question to the language model']);
/** What a step went over. */
export function overLimits(s: Step): string[] {
  const failures = failuresIn(s);
  return [
    ...(failures ? [`${failures} failed`] : []),
    ...Object.entries(s.kinds).flatMap(([kind, t]) => {
      const limit = kind === SEARCH ? LIMITS[SEARCH] : LIMITS.other;
      return !FOR_THE_MODEL.has(kind) && (t.p95 > limit) ? [`${kind} took ${Math.round(t.p95)} ms instead of ${limit}`] : [];
    }),
  ];
}
export function verdict(steps: readonly Step[], where: string): string {
  const upTo = steps.findIndex((s) => overLimits(s).length);
  const good = upTo < 0 ? steps.at(-1) : steps[upTo - 1];
  const limits = `95 of 100 plain searches within ${LIMITS[SEARCH]} ms, 95 of 100 of everything else but the language model within ${LIMITS.other} ms, and nothing failed`;
  const next = upTo < 0 ? '' : ` With ${steps[upTo]?.viewers}: ${overLimits(steps[upTo] as Step).join('; ')}.`;
  return good ? `On ${where} the server stayed within the limits with up to ${good.viewers} viewer${good.viewers === 1 ? '' : 's'} at once (${limits}).${next}` : `On ${where} the server did not stay within the limits (${limits}).${next}`;
}

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
export function table(rows: readonly (readonly (string | number)[])[]): string {
  const widths = rows[0]?.map((_, c) => Math.max(...rows.map((r) => String(r[c] ?? '').length))) ?? [];
  return rows.map((r) => r.map((x, c) => (c ? String(x).padStart(widths[c] ?? 0) : String(x).padEnd(widths[c] ?? 0))).join('  ')).join('\n');
}
export function describe(s: Step): string {
  const names = [...new Set([...Object.keys(s.kinds), ...Object.keys(s.busy)])];
  const failed = (kind: string) => Object.entries(s.failed).reduce((n, [k, v]) => n + (k.startsWith(`${kind}: `) ? v : 0), 0);
  const { load } = s;
  return [
    `\n${s.name}: ${s.requests} requests in ${s.seconds} s, ${s.perSecond} a second`,
    table([['', 'count', 'median', '95%', '99%', 'worst', 'busy', 'failed'], ...names.map((k) => {
      const t = s.kinds[k];
      return [k, t?.count ?? 0, t?.median ?? '', t?.p95 ?? '', t?.p99 ?? '', t?.worst ?? '', s.busy[k] ?? 0, failed(k)];
    })]),
    `Times in ms. Memory at most ${mb(load.peakMemory)} (at the end ${mb(load.memory)}, ${mb(load.heap)} of it JavaScript). Processors busy: ${load.processors}${load.processorsBySystem === undefined ? '' : ` (${load.processorsBySystem} by the system's count)`}.`,
    ...(s.searchLater?.count ? [`Plain searches once everybody had opened the app, from 10 s on: median ${s.searchLater.median}, 95% ${s.searchLater.p95}, worst ${s.searchLater.worst}.`] : []),
    `Searched by words only: ${s.wordsOnly}. Questions the language model had no time for: ${s.unanswered}. Titles shown to who may not see them: ${s.forbidden}. Changes lost: ${s.lost}. This test was late by ${s.late.p99} ms (99%), at worst ${s.late.worst} ms.`,
    ...Object.entries(s.failed).map(([k, n]) => `FAILED ${n} times: ${k}`),
  ].join('\n');
}
