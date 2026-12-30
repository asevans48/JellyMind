/** Reads a Jellyfin library into what the index holds. */
import { createHash } from 'node:crypto';
import { cleanGenres, genresInTags } from '@jellymind/app-logic';
import type { BaseItemDto, JellyfinClient } from '@jellymind/jellyfin';
import type { IndexItem } from '@jellymind/store';

const TICKS = 10_000_000;
export interface LibraryRef { id: string; type: string | undefined }
export interface CollectionRef { id: string; items: string[] }

const ROLES = new Set(['Actor', 'GuestStar', 'Director', 'Writer', 'Creator']);
function indexItem(i: BaseItemDto, collections: string[]): IndexItem {
  const people = (i.People ?? []).filter((p) => p.Name && ROLES.has(p.Type ?? ''));
  // The leading cast, and everyone who made it.
  const named = [...people.filter((p) => p.Type === 'Actor').slice(0, 12), ...people.filter((p) => p.Type !== 'Actor').slice(0, 8)];
  const names = (list: { Name?: string | null }[] | null | undefined) => (list ?? []).flatMap((x) => x.Name ?? []);
  const listed = cleanGenres(i.Genres ?? []);
  const matched = genresInTags(i.Tags ?? [], listed);
  return {
    id: i.Id ?? '', type: i.Type === 'Episode' ? 'Episode' : i.Type === 'Series' ? 'Series' : 'Movie', title: i.Name ?? '',
    originalTitle: i.OriginalTitle && i.OriginalTitle !== i.Name ? i.OriginalTitle : undefined, year: i.ProductionYear ?? undefined,
    genres: [...listed, ...matched], ...(matched.length ? { matched } : {}), tags: i.Tags ?? [], people: [...new Set(names(named))], studios: names(i.Studios),
    overview: i.Overview ?? '', tagline: i.Taglines?.[0], runtime: i.RunTimeTicks ? i.RunTimeTicks / TICKS : undefined,
    rating: i.CommunityRating ?? undefined, added: i.DateCreated ?? undefined, seriesId: i.SeriesId ?? undefined,
    seriesTitle: i.SeriesName ?? undefined, season: i.ParentIndexNumber ?? undefined, episode: i.IndexNumber ?? undefined, collections,
  };
}

/** Libraries of movies, shows, or both. */
export const watchable = <T extends LibraryRef>(libraries: readonly T[]): T[] =>
  libraries.filter((l) => l.type === undefined || l.type === 'movies' || l.type === 'tvshows');

export async function readCollections(client: JellyfinClient, libraries: readonly LibraryRef[]): Promise<CollectionRef[]> {
  const out: CollectionRef[] = [];
  for (const lib of libraries.filter((l) => l.type === 'boxsets')) {
    for (const c of await client.children(lib.id)) {
      if (c.Type === 'BoxSet' && c.Id) out.push({ id: c.Id, items: (await client.children(c.Id)).flatMap((i) => i.Id ?? []) });
    }
  }
  return out;
}

/** In pages: movies and series, then episodes. Nothing about the viewer. */
export async function* indexPages(client: JellyfinClient, libraries: readonly LibraryRef[], collections: readonly CollectionRef[]): AsyncGenerator<IndexItem[]> {
  const member = new Map<string, string[]>();
  for (const c of collections) for (const id of c.items) member.set(id, [...(member.get(id) ?? []), c.id]);
  for (const types of [['Movie', 'Series'], ['Episode']] as const) {
    for (const lib of watchable(libraries)) {
      if (types[0] === 'Episode' && lib.type === 'movies') continue;
      for (let startIndex = 0; ; ) {
        const page = await client.items({
          libraryId: lib.id, types: [...types], startIndex, limit: 250, sortBy: 'SortName',
          fields: types[0] === 'Episode' ? ['Overview'] : ['Overview', 'Genres', 'DateCreated', 'People', 'Tags', 'Studios', 'Taglines', 'OriginalTitle'],
        });
        yield page.items.flatMap((i) => (i.Id ? [indexItem(i, member.get(i.Id) ?? [])] : []));
        startIndex += page.items.length;
        if (!page.items.length || startIndex >= page.total) break;
      }
    }
  }
}

/** The ids of every movie, series and episode this client's user may see. */
export async function visibleIds(client: JellyfinClient): Promise<Set<string>> {
  const seen = new Set<string>();
  for (const lib of watchable(await client.libraries())) {
    for (let startIndex = 0; ; ) {
      const page = await client.items({ libraryId: lib.id, types: ['Movie', 'Series', 'Episode'], startIndex, limit: 1000, sortBy: 'SortName', userData: false });
      for (const i of page.items) if (i.Id) seen.add(i.Id);
      startIndex += page.items.length;
      if (!page.items.length || startIndex >= page.total) break;
    }
  }
  return seen;
}

/**
 * Changes when a movie, series or episode is added, removed or saved with other details. Far lighter
 * than reading the library: the server's own mark for each title, a thousand at a time.
 */
export async function fingerprint(client: JellyfinClient): Promise<string> {
  const marks = new Set<string>();
  for (const lib of watchable(await client.libraries())) {
    for (let startIndex = 0; ; ) {
      const page = await client.items({ libraryId: lib.id, types: ['Movie', 'Series', 'Episode'], startIndex, limit: 1000, sortBy: 'SortName', fields: ['Etag'] });
      for (const i of page.items) marks.add(`${i.Id} ${i.Etag ?? ''}`);
      startIndex += page.items.length;
      if (!page.items.length || startIndex >= page.total) break;
    }
  }
  return createHash('sha256').update([...marks].toSorted().join('\n')).digest('hex');
}
