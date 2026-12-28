import { createHash } from 'node:crypto';
import type { AiProvider } from '@jellymind/ai';
import { KNOWN_GENRES } from '@jellymind/app-logic';
import type { IndexItem } from '@jellymind/store';
import { z } from 'zod';

/** What the language model said about one title, kept until the title's entry changes. */
export interface Matched { key: string; genres: string[] }

/** Raise this when the question changes, so every title is asked about again. */
const VERSION = 1;
/** Out of 10. Below this a genre only plays a part. Tried on the owner's library. */
const ENOUGH = 7;

const listed = (i: IndexItem) => i.genres.filter((g) => !i.matched?.includes(g));
const keys = new WeakMap<IndexItem, string>();
export function keyOf(i: IndexItem): string {
  let key = keys.get(i);
  if (!key) {
    key = createHash('sha256').update(JSON.stringify([VERSION, i.type, i.title, i.year, i.overview, listed(i)])).digest('hex').slice(0, 16);
    keys.set(i, key);
  }
  return key;
}

/** The title with what was matched to it, if that still holds. */
export function withMatched(i: IndexItem, m: Matched | undefined): IndexItem {
  const more = m?.key === keyOf(i) ? m.genres.filter((g) => !i.genres.includes(g)) : [];
  return more.length ? { ...i, genres: [...i.genres, ...more], matched: [...(i.matched ?? []), ...more] } : i;
}

const SYSTEM = `You help a home movie and TV app list titles under every genre they belong to. You are given one title.
Score how strongly it belongs to each genre, from 0 to 10, from what critics and fans say about it and from its setting, characters and style. Judge each genre by itself, and not only by the catalogue's own genres.
10: a defining example. 7: clearly one of its genres, and fans of the genre would look for it there. 4: some elements. 0: none.
A genre can come from style: gunslingers, bounty hunters and lawless frontier towns make a Western, in any century or on any planet.
Reply with every genre you score 4 or more, and leave out the rest.`;

/** The genres a title belongs to beside those it has. */
export async function matchGenres(i: IndexItem, llm: AiProvider, signal?: AbortSignal): Promise<string[]> {
  const others = KNOWN_GENRES.filter((g) => !i.genres.includes(g));
  const schema = z.object({ fits: z.array(z.object({ genre: z.enum(others as [string, ...string[]]), score: z.number() })) });
  const user = [
    `${i.title}${i.year ? ` (${i.year})` : ''}, ${i.type === 'Series' ? 'TV series' : 'movie'}.`, i.overview.slice(0, 400),
    i.tags.length ? `Tags: ${i.tags.slice(0, 20).join(', ')}.` : '', `Already listed under: ${i.genres.join(', ') || 'nothing'}.`,
    `Consider each of these: ${others.join(', ')}.`,
  ].filter(Boolean).join(' ');
  const { fits } = await llm.chatJson({ system: SYSTEM, user, name: 'genres', schema, ...(signal ? { signal } : {}) });
  return others.filter((g) => fits.some((f) => f.genre === g && f.score >= ENOUGH));
}
