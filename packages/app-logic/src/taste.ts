import type { Library } from './types.ts';

const DAY = 86_400_000;
const HALF_LIFE = 90;

/** What the viewer likes, for Core. Sent with each question and not kept there. */
export interface TasteSignals {
  liked: { id: string; weight: number; saved?: boolean }[];
  disliked: { id: string; weight: number }[];
  exclude: string[];
  seeds: string[];
}

/**
 * What a rating of the viewer's own adds. Five stars count like a saved title and do not fade either. Three say nothing
 * beyond having watched it.
 */
const LIKED: Record<number, number> = { 4: 1.5, 5: 3 };
const DISLIKED: Record<number, number> = { 1: 1, 2: 0.6 };

/** Weights follow section 5.1 of the design plan. */
export function tasteOf(library: Pick<Library, 'titles' | 'finish' | 'next' | 'lists'>, now: number): TasteSignals {
  const following = new Set(library.next.flatMap((c) => c.seriesId ?? []));
  // Lists made by rules say nothing about the viewer.
  const picked = new Set(library.lists.filter((l) => l.kind === 'playlist' && !l.smart).flatMap((l) => l.items));
  const liked: TasteSignals['liked'] = [];
  const disliked: TasteSignals['disliked'] = [];
  const exclude: string[] = [];
  for (const c of library.titles) {
    const days = c.lastPlayed ? (now - Date.parse(c.lastPlayed)) / DAY : undefined;
    const recent = days === undefined ? 0.3 : Math.max(0.2, 0.5 ** (Math.max(0, days) / HALF_LIFE));
    const started = c.position > 0 || following.has(c.id);
    const against = DISLIKED[c.mine ?? 0];
    if (c.hidden) disliked.push({ id: c.id, weight: 1 });
    // It says more than that the title was saved or watched.
    else if (against) disliked.push({ id: c.id, weight: against });
    else {
      const abandoned = c.position > 0 && c.duration && c.position / c.duration < 0.2 && (days ?? 0) > 30;
      let weight = (c.favourite ? 3 : 0) + (LIKED[c.mine ?? 0] ?? 0) + (picked.has(c.id) ? 0.3 : 0);
      if (abandoned) disliked.push({ id: c.id, weight: 0.3 });
      else if (c.played) weight += recent;
      else if (started) weight += recent * 0.7;
      if (weight) liked.push({ id: c.id, weight, ...(c.favourite ? { saved: true } : {}) });
    }
    // Whoever rated a title knows it.
    if (c.played || started || c.hidden || c.mine) exclude.push(c.id);
  }
  // Finished lately, then saved: alternating, so neither crowds out the other.
  const by = (list: Library['titles']) => list.toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? '') || (b.rating ?? 0) - (a.rating ?? 0)).map((c) => c.id);
  const open = library.titles.filter((c) => !c.hidden && !DISLIKED[c.mine ?? 0]);
  const watched = by(open.filter((c) => c.lastPlayed && (c.played || following.has(c.id))));
  const saved = by(open.filter((c) => c.favourite && !c.played));
  const seeds: string[] = [];
  for (let i = 0; i < 6; i++) for (const list of [watched, saved]) if (list[i] !== undefined && !seeds.includes(list[i] as string)) seeds.push(list[i] as string);
  return { liked, disliked, exclude, seeds };
}
