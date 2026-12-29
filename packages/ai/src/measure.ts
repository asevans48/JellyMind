import { refused, timedOut, type Answer } from './resource.ts';

const STEPS = [1, 2, 4, 8];
/** Going up a step has to give this much more in all. Less is a queue inside the server. */
const RISE = 1.15;

export interface Step { atOnce: number; ms: number; /** Missing when the server does not count them. */ tokens?: number | undefined }
export interface Measured { limit: number; steps: Step[] }

/** Tokens a second in all, or answers a second when either step has no count of tokens. */
const gain = (a: Step, b: Step): number => {
  const tokens = a.tokens !== undefined && b.tokens !== undefined;
  const rate = (s: Step) => (tokens ? (s.tokens ?? 0) : s.atOnce) / s.ms;
  return rate(b) / rate(a);
};

/**
 * Asks 1, 2, 4 and 8 short questions at once, and stops at the first step that is no faster in all: 16 questions,
 * and at most 4 more. Undefined when the server did not answer at all. Throws when stopped.
 */
export async function measure(ask: (n: number, signal: AbortSignal) => Promise<Answer>, { signal, now = () => performance.now() }: { signal: AbortSignal; now?: () => number }): Promise<Measured | undefined> {
  let asked = 0;
  const run = async (atOnce: number): Promise<Step> => {
    const from = now();
    const answers = await Promise.all(Array.from({ length: atOnce }, () => ask(asked++, signal)));
    const tokens = answers.every((a) => a.tokens) ? answers.reduce((s, a) => s + (a.tokens ?? 0), 0) : undefined;
    return { atOnce, ms: Math.max(1, now() - from), tokens };
  };
  const steps: Step[] = [];
  let best: Step | undefined;
  try {
    // The first question may have to wait for the model to be loaded, so it does not count.
    await run(1);
    for (const n of STEPS) {
      let step = await run(n);
      if (best && gain(best, step) < RISE && n <= 4) {
        // One slow answer would make a small number of places look like all there are.
        const second = await run(n);
        if (gain(step, second) > 1) step = second;
      }
      steps.push(step);
      if (best && gain(best, step) < RISE) break;
      best = step;
    }
  } catch (e) {
    signal.throwIfAborted();
    if (!refused(e) && !timedOut(e)) return undefined;
  }
  return best && { limit: best.atOnce, steps };
}
