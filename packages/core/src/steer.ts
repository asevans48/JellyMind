import { moodOf } from '@jellymind/app-logic';
import { standardised } from './vectors.ts';

/** How close titles are to a text, in standard deviations from the average of the library. Those without a vector are missing. */
export type Scores = ReadonlyMap<string, number>;
export const scoresOf = (hits: readonly { id: string; score: number }[]): Scores => {
  const z = standardised(hits.map((h) => h.score));
  return new Map(hits.map((h, i) => [h.id, z[i] as number]));
};
/** The closest a title comes to any of several texts. */
export function closest(all: readonly Scores[]): Scores {
  const out = new Map<string, number>();
  for (const s of all) for (const [id, z] of s) out.set(id, Math.max(z, out.get(id) ?? -Infinity));
  return out;
}

/** What is looked for to find titles with something that is not wanted. */
export const avoidedText = (word: string): string => moodOf(word)?.fuller ?? word;

/*
 * These numbers were tried on the titles of the mock with the built-in model, 12 descriptions against 4 moods. Of the first
 * 8 titles 15% had the mood when nothing was done, 9% when only the closer ones were dropped, and 5% with this. The
 * comparison alone would drop titles that are far from both, so some closeness has to be there first.
 */
const CLOSE = 1;
/** With nothing asked for to compare with. */
const PLAINLY = 1.25;

/** Whether what is not wanted describes a title, and better than what is. */
export const unwanted = (id: string, avoided: Scores, wanted: Scores): boolean => {
  const z = avoided.get(id) ?? 0;
  return z >= CLOSE && z > (wanted.get(id) ?? 0);
};
/** Best first, where being close to what is not wanted counts as much against a title as being close to the rest counts for it. */
export function steered(ids: readonly string[], avoided: Scores, wanted: Scores): string[] {
  const value = (id: string) => (wanted.get(id) ?? 0) - Math.max(0, avoided.get(id) ?? 0);
  return ids.filter((id) => !unwanted(id, avoided, wanted)).toSorted((a, b) => value(b) - value(a));
}
/** For a list in an order of its own, which it keeps unless nearly all of it is like that. */
export function spared<T extends { id: string }>(list: readonly T[], avoided: Scores): T[] {
  const without = (z: Scores) => list.filter((x) => (z.get(x.id) ?? 0) < PLAINLY);
  const left = without(avoided);
  if (left.length * 2 >= list.length) return left;
  // "Horror, but not too scary": all of it is. So only what stands out among these goes, and the mildest come first.
  const among = scoresOf(list.flatMap(({ id }) => (avoided.has(id) ? [{ id, score: avoided.get(id) as number }] : [])));
  return without(among).toSorted((a, b) => (among.get(a.id) ?? 0) - (among.get(b.id) ?? 0));
}
