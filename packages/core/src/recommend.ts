import type { IndexItem } from '@jellymind/store';
import { cluster, diversify, dot } from './vectors.ts';

/** One viewer's history, sent with each question. Core does not keep it. */
export interface Taste {
  /** Heavier means more liked or more recent. */
  liked: { id: string; weight: number; saved?: boolean | undefined }[];
  disliked: { id: string; weight: number }[];
  /** Never recommended: watched, started or turned down. */
  exclude: string[];
  /** Titles to build "because" rows from, best first. */
  seeds: string[];
}
export interface Recommended { id: string; score: number; because?: string }
export interface Recommendations {
  picks: Recommended[];
  /** How well each title that may be recommended fits, from 0 to 1. */
  fit: Record<string, number>;
}

/** Interest points: the kinds of things this viewer likes, at most five. */
export function interests(liked: { v: readonly number[]; weight: number }[]): { centre: number[]; share: number }[] {
  const total = liked.reduce((s, l) => s + l.weight, 0);
  const k = Math.max(1, Math.min(5, Math.round(Math.sqrt(liked.length / 2))));
  return cluster(liked.map((l) => l.v), k, liked.map((l) => l.weight)).map((c) => ({
    centre: c.centre, share: c.members.reduce((s, i) => s + (liked[i]?.weight ?? 0), 0) / total,
  }));
}

export function recommend(
  taste: Taste, items: ReadonlyMap<string, IndexItem>, vectors: ReadonlyMap<string, number[]>, limit = 24,
): Recommendations {
  const liked = taste.liked.flatMap((l) => {
    const v = vectors.get(l.id);
    return v && l.weight > 0 ? [{ ...l, v }] : [];
  });
  const disliked = taste.disliked.flatMap((l) => {
    const v = vectors.get(l.id);
    return v ? [{ ...l, v }] : [];
  });
  const out = new Set(taste.exclude);
  const open = [...vectors].filter(([id]) => !out.has(id));
  const opinion = (id: string) => ((items.get(id)?.rating ?? 6) - 6) / 100;
  const points = interests(liked);
  const scored = open.map(([id, v]) => {
    const near = points.map((p) => dot(v, p.centre));
    const best = points.length ? Math.max(...near) : 0;
    // Closeness to one title counts too: a favourite may be unlike everything else that was watched.
    const closest = liked.reduce((m, l) => Math.max(m, dot(v, l.v) * Math.min(1, 0.7 + 0.1 * l.weight)), 0);
    const against = disliked.reduce((m, d) => Math.max(m, dot(v, d.v) * d.weight), 0);
    return { id, point: near.indexOf(best), score: 0.6 * best + 0.4 * closest - 0.35 * Math.max(0, against - 0.5) + opinion(id) * (points.length ? 1 : 10) };
  }).toSorted((a, b) => b.score - a.score);
  const top = scored[0]?.score ?? 1;
  const low = scored.at(-1)?.score ?? 0;
  const fit = Object.fromEntries(scored.map((s) => [s.id, (s.score - low) / (top - low || 1)]));

  // Each interest gets its share of the row, so the largest cannot fill it.
  const room = points.map((p) => Math.max(2, Math.ceil(limit * p.share * 1.25)));
  const varied = diversify(scored, vectors, limit * 3, 0.2);
  const chosen = varied.filter((s) => !points.length || (room[s.point] = (room[s.point] ?? 0) - 1) >= 0).slice(0, limit);
  const picks = chosen.map(({ id, score }) => {
    const v = vectors.get(id) as number[];
    // A title that was saved or put in a playlist, and not watched, may be picked itself. It is no reason for itself.
    const why = liked.filter((l) => l.id !== id).map((l) => ({ id: l.id, s: dot(v, l.v) * Math.min(1, 0.8 + 0.05 * l.weight) })).toSorted((a, b) => b.s - a.s)[0];
    return { id, score, ...(why ? { because: why.id } : {}) };
  });
  return { picks, fit };
}
