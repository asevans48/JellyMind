import { isBusy, refused, type Asks } from '@jellymind/ai';
import type { IndexItem } from '@jellymind/store';
import { z } from 'zod';
import { plain } from './text.ts';
import { cluster, clustering, dot, type InParts } from './vectors.ts';

/** A group of titles about the same sort of thing, found by JellyMind. */
export interface Theme {
  id: string;
  name: string;
  description?: string | undefined;
  /** Most typical first. */
  items: string[];
  /** Named by a language model. Otherwise the name is made of genres. */
  written: boolean;
}
export interface ThemeState { fingerprint: string; titles: number; themes: Theme[] }

const SMALLEST = 6;
const PER_THEME = 18;

/** Groups the library, which takes seconds for a large one. Themes that match an earlier one keep its id and name. */
export function* findThemes(items: ReadonlyMap<string, IndexItem>, vectors: ReadonlyMap<string, number[]>, earlier: readonly Theme[] = []): InParts<Theme[]> {
  const ids = [...vectors.keys()].filter((id) => items.has(id)).toSorted();
  if (ids.length < SMALLEST * 2) return [];
  const all = ids.map((id) => vectors.get(id) as number[]);
  const [whole] = cluster(all, 1);
  const spread = all.reduce((s, v) => s + dot(v, whole?.centre ?? v), 0) / all.length;
  const k = Math.max(2, Math.min(60, Math.round(ids.length / PER_THEME)));
  const groups = (yield* clustering(all, k))
    .map(({ centre, members }) => {
      const near = members.map((i) => ({ id: ids[i] as string, s: dot(all[i] as number[], centre) })).toSorted((a, b) => b.s - a.s);
      return { tight: near.reduce((s, n) => s + n.s, 0) / near.length, items: near.map((n) => n.id) };
    })
    // No closer together than the library as a whole means it is only what was left over.
    .filter((g) => g.items.length >= SMALLEST && g.tight > spread + 0.01)
    .toSorted((a, b) => b.tight - a.tight);

  const names = new Set<string>();
  const taken = new Set<string>();
  const out: Theme[] = [];
  for (const g of groups) {
    yield;
    out.push(themeOf(g));
  }
  return out;

  function themeOf(g: { items: string[] }): Theme {
    const same = earlier
      .filter((t) => !taken.has(t.id))
      .map((t) => ({ t, shared: t.items.filter((i) => g.items.includes(i)).length / Math.max(t.items.length, g.items.length) }))
      .toSorted((a, b) => b.shared - a.shared)[0];
    if (same && same.shared >= 0.5) {
      taken.add(same.t.id);
      names.add(same.t.name);
      return { ...same.t, items: g.items };
    }
    const name = plainName(g.items.flatMap((i) => items.get(i) ?? []), items, names);
    names.add(name);
    return { id: `t${g.items[0]}`, name, items: g.items, written: false };
  }
}

/** Without a language model: the genres this group has more of than the library does, and its decade. */
function plainName(group: IndexItem[], items: ReadonlyMap<string, IndexItem>, taken: ReadonlySet<string>): string {
  const titles = [...items.values()].filter((i) => i.type !== 'Episode');
  const share = (list: IndexItem[], genre: string) => list.filter((i) => i.genres.includes(genre)).length / list.length;
  const genres = [...new Set(group.flatMap((i) => i.genres))]
    .map((g) => ({ g, mine: share(group, g), lift: share(group, g) / share(titles, g) }))
    .filter((x) => x.mine >= 0.3)
    .toSorted((a, b) => b.mine * Math.log2(1 + b.lift) - a.mine * Math.log2(1 + a.lift))
    .map((x) => x.g);
  const decades = new Map<number, number>();
  for (const i of group) if (i.year) decades.set(Math.floor(i.year / 10) * 10, (decades.get(Math.floor(i.year / 10) * 10) ?? 0) + 1);
  const [decade, count] = [...decades].toSorted((a, b) => b[1] - a[1])[0] ?? [0, 0];
  const when = count > group.length * 0.5 ? `${decade}s` : undefined;
  const parts = [...genres.slice(0, 2), when].filter((x) => x !== undefined);
  for (const extra of [undefined, ...genres.slice(2), `Like ${group[0]?.title}`]) {
    const name = [...parts, extra].filter((x) => x !== undefined).join(' · ');
    if (name && !taken.has(name)) return name;
  }
  return `Like ${group[0]?.title}`;
}

const Named = z.object({ name: z.string(), description: z.string() });
const SYSTEM = `You name rows on the home page of a movie and TV app, like "Slow-burn space dramas" or "Heists gone wrong".
You are given titles that were grouped because their stories are alike. Say what most of them share.
name: two to four words, plain and specific, sentence case. Not a genre on its own, not a title, not a person, no quotes.
description: one sentence of at most 14 words.`;

/** Asks for a better name. Undefined when the model fails or gives a name that says nothing. Throws when it is too busy to try. */
export async function nameTheme(theme: Theme, items: ReadonlyMap<string, IndexItem>, llm: Asks, taken: readonly string[], signal?: AbortSignal): Promise<Theme | undefined> {
  const list = theme.items.slice(0, 12).flatMap((id) => {
    const i = items.get(id);
    return i ? [`- ${i.title}${i.year ? ` (${i.year})` : ''}. ${i.genres.join(', ')}. ${i.overview.slice(0, 160)}`] : [];
  });
  const user = `${list.join('\n')}${taken.length ? `\n\nNames already used: ${taken.join('; ')}` : ''}`;
  try {
    const reply = await llm.chatJson({ system: SYSTEM, user, name: 'theme', schema: Named, ...(signal ? { signal } : {}) });
    const name = reply.name.trim().replace(/^["'“]|["'”.]$/g, '');
    const genres = new Set([...items.values()].flatMap((i) => i.genres.map(plain)));
    const words = name.split(/\s+/).length;
    if (!name || words > 5 || name.length > 40 || genres.has(plain(name)) || taken.some((t) => plain(t) === plain(name))) return undefined;
    return { ...theme, name, description: reply.description.trim().slice(0, 140), written: true };
  } catch (e) {
    signal?.throwIfAborted();
    if (isBusy(e) || refused(e)) throw e;
    return undefined;
  }
}
