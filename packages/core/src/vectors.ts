export const dot = (a: readonly number[], b: readonly number[]): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
};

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
