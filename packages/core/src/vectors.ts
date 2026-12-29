export const dot = (a: readonly number[], b: readonly number[]): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
};

/** How far each value is above the average of all, in standard deviations. All 0 when they are the same. */
export function standardised(values: readonly number[]): number[] {
  const mean = values.reduce((a, b) => a + b, 0) / (values.length || 1);
  const spread = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length || 1));
  return values.map((v) => (spread > 1e-9 ? (v - mean) / spread : 0));
}

/** Picks good candidates that differ from the ones already picked. */
export function diversify<T extends { id: string; score: number }>(
  candidates: readonly T[], vectors: ReadonlyMap<string, readonly number[]>, limit: number, variety = 0.3,
): T[] {
  const left = candidates.toSorted((a, b) => b.score - a.score).slice(0, Math.max(limit * 5, 60));
  const best = left[0]?.score ?? 1;
  const span = best - (left.at(-1)?.score ?? 0) || 1;
  // How alike each remaining candidate is to the nearest one picked so far.
  const near = left.map(() => 0);
  const out: T[] = [];
  while (out.length < limit && left.length) {
    let pick = 0;
    let top = -Infinity;
    left.forEach((c, i) => {
      const value = (1 - variety) * ((c.score - best) / span + 1) - variety * (near[i] ?? 0);
      if (value > top) [top, pick] = [value, i];
    });
    const [chosen] = left.splice(pick, 1);
    near.splice(pick, 1);
    if (!chosen) break;
    out.push(chosen);
    const v = vectors.get(chosen.id);
    if (v) left.forEach((c, i) => {
      const w = vectors.get(c.id);
      if (w) near[i] = Math.max(near[i] ?? 0, dot(v, w));
    });
  }
  return out;
}

/** The same numbers on every run, so rows do not shuffle between launches. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Cluster { centre: number[]; members: number[] }
/**
 * K-means on directions. Vectors must have length 1. Empty clusters are left out.
 * One run can settle badly, depending on where it starts, so the best of several is kept.
 */
export function cluster(vectors: readonly (readonly number[])[], k: number, weights?: readonly number[], tries = 4): Cluster[] {
  let best: Cluster[] = [];
  let top = -Infinity;
  for (let i = 0; i < (k > 1 ? tries : 1); i++) {
    const found = attempt(vectors, k, weights, i);
    const fit = found.reduce((s, c) => s + c.members.reduce((m, j) => m + dot(vectors[j] as number[], c.centre) * (weights?.[j] ?? 1), 0), 0);
    if (fit > top) [top, best] = [fit, found];
  }
  return best;
}
function attempt(vectors: readonly (readonly number[])[], k: number, weights: readonly number[] | undefined, seed: number): Cluster[] {
  const size = vectors[0]?.length ?? 0;
  const count = Math.min(k, vectors.length);
  if (!count) return [];
  const next = random(vectors.length * 31 + k + seed * 7919);
  const weight = (i: number) => weights?.[i] ?? 1;
  // Each new centre is far from the ones before it.
  const centres = [[...(vectors[Math.floor(next() * vectors.length)] as number[])]];
  const far = vectors.map(() => Infinity);
  while (centres.length < count) {
    const last = centres.at(-1) as number[];
    vectors.forEach((v, i) => (far[i] = Math.min(far[i] as number, Math.max(0, 1 - dot(v, last)) * weight(i))));
    let at = next() * far.reduce((a, b) => a + b, 0);
    let pick = far.findIndex((f) => (at -= f) <= 0);
    if (pick < 0) pick = far.indexOf(Math.max(...far));
    centres.push([...(vectors[pick] as number[])]);
  }
  let belongs = vectors.map(() => -1);
  for (let round = 0; round < 30; round++) {
    const now = vectors.map((v) => {
      let best = 0;
      let top = -Infinity;
      centres.forEach((c, i) => {
        const s = dot(v, c);
        if (s > top) [top, best] = [s, i];
      });
      return best;
    });
    if (now.every((c, i) => c === belongs[i])) break;
    belongs = now;
    centres.forEach((_, c) => {
      const sum = Array.from({ length: size }, () => 0);
      let any = false;
      vectors.forEach((v, i) => {
        if (now[i] !== c) return;
        any = true;
        for (let d = 0; d < size; d++) sum[d] = (sum[d] as number) + (v[d] as number) * weight(i);
      });
      const length = Math.hypot(...sum);
      if (any && length) centres[c] = sum.map((x) => x / length);
    });
  }
  return centres.map((centre, c) => ({ centre, members: belongs.flatMap((b, i) => (b === c ? [i] : [])) })).filter((c) => c.members.length);
}
