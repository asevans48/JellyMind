import { cleanGenres, settle, withOverlay, type Card, type Library, type ListCard } from '@jellymind/app-logic';
import type { IndexItem } from '@jellymind/core';
import type { BaseItemDto, JellyfinClient } from '@jellymind/jellyfin';
import type { Details } from '../api.ts';
import { Overlay } from './overlay.ts';

const TICKS = 10_000_000;
const PAGE = 500;
const SMART = /\s*\[smart\]\s*$/i;

const CODECS: Record<string, string> = { mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', h264: 'H.264', hevc: 'HEVC', vc1: 'VC-1' };

const artUrl = (id: string, type: string, tag: string) => `jm://art/${id}/${type}/${encodeURIComponent(tag)}`;

const ROLES = new Set(['Actor', 'GuestStar', 'Director', 'Writer', 'Creator']);
function indexItem(i: BaseItemDto, collections: string[]): IndexItem {
  const people = (i.People ?? []).filter((p) => p.Name && ROLES.has(p.Type ?? ''));
  // The leading cast, and everyone who made it.
  const named = [...people.filter((p) => p.Type === 'Actor').slice(0, 12), ...people.filter((p) => p.Type !== 'Actor').slice(0, 8)];
  const names = (list: { Name?: string | null }[] | null | undefined) => (list ?? []).flatMap((x) => x.Name ?? []);
  return {
    id: i.Id ?? '', type: i.Type === 'Episode' ? 'Episode' : i.Type === 'Series' ? 'Series' : 'Movie', title: i.Name ?? '',
    originalTitle: i.OriginalTitle && i.OriginalTitle !== i.Name ? i.OriginalTitle : undefined, year: i.ProductionYear ?? undefined,
    genres: cleanGenres(i.Genres ?? []), tags: i.Tags ?? [], people: [...new Set(names(named))], studios: names(i.Studios),
    overview: i.Overview ?? '', tagline: i.Taglines?.[0], runtime: i.RunTimeTicks ? i.RunTimeTicks / TICKS : undefined,
    rating: i.CommunityRating ?? undefined, added: i.DateCreated ?? undefined, seriesId: i.SeriesId ?? undefined,
    seriesTitle: i.SeriesName ?? undefined, season: i.ParentIndexNumber ?? undefined, episode: i.IndexNumber ?? undefined, collections,
  };
}

/** Reads the library once, keeps it in memory, and applies the changes kept on this device. */
export class LibraryService {
  readonly #client: JellyfinClient;
  readonly #overlay: Overlay;
  /** Not interested. Jellyfin has no place for it, so it always stays on this device. */
  readonly #hidden: Overlay;
  readonly #items = new Map<string, BaseItemDto>();
  #titles: BaseItemDto[] = [];
  #lists: ListCard[] = [];
  #playlistsAvailable = false;
  #libraries: { id: string; type: string | undefined }[] = [];

  constructor(client: JellyfinClient, overlay: Overlay, hidden = new Overlay()) {
    this.#client = client;
    this.#overlay = overlay;
    this.#hidden = hidden;
  }
  get #local(): boolean {
    return this.#client.mode.readOnly;
  }
  get localChanges(): number {
    return this.#local ? this.#overlay.all().length : 0;
  }

  #keep(items: BaseItemDto[]): BaseItemDto[] {
    // Later answers may carry fewer fields, so they add to what is known instead of replacing it.
    for (const i of items) if (i.Id) this.#items.set(i.Id, { ...this.#items.get(i.Id), ...i });
    return items;
  }

  async load(): Promise<void> {
    this.#libraries = await this.#client.libraries();
    const titles: BaseItemDto[] = [];
    for (const lib of this.#watchable()) {
      for (let startIndex = 0; ; ) {
        const page = await this.#client.items({
          libraryId: lib.id, types: ['Movie', 'Series'], startIndex, limit: PAGE, fields: ['Overview', 'Genres', 'DateCreated'],
          sortBy: 'SortName',
        });
        titles.push(...this.#keep(page.items));
        startIndex += page.items.length;
        if (!page.items.length || startIndex >= page.total) break;
      }
    }
    // A film in two libraries is one film.
    this.#titles = [...new Map(titles.map((t) => [t.Id, t])).values()];
    await this.#loadLists();
  }
  #watchable() {
    return this.#libraries.filter((l) => l.type === undefined || l.type === 'movies' || l.type === 'tvshows');
  }

  async #loadLists(): Promise<void> {
    const lists: ListCard[] = [];
    const add = (kind: ListCard['kind'], list: BaseItemDto, items: BaseItemDto[]) => {
      this.#keep(items);
      const watchable = items.filter((i) => i.Type === 'Movie' || i.Type === 'Series' || i.Type === 'Episode');
      if (!list.Id || !watchable.length) return;
      lists.push({
        id: list.Id, kind, title: (list.Name ?? '').replace(SMART, ''), smart: SMART.test(list.Name ?? ''),
        items: watchable.flatMap((i) => i.Id ?? []),
        art: watchable.flatMap((i) => this.card(i).poster ?? this.card(i).wide ?? []).slice(0, 4),
      });
    };
    for (const lib of this.#libraries.filter((l) => l.type === 'boxsets')) {
      for (const c of await this.#client.children(lib.id)) {
        if (c.Type === 'BoxSet' && c.Id) add('collection', c, await this.#client.children(c.Id));
      }
    }
    const playlists = await this.#client.playlists();
    this.#playlistsAvailable = playlists !== undefined;
    for (const p of playlists ?? []) if (p.Id) add('playlist', p, (await this.#client.playlistItems(p.Id)) ?? []);
    this.#lists = lists;
  }

  /** Everything worth indexing, in pages: movies and series, then episodes. Nothing about the viewer. */
  async *indexItems(): AsyncGenerator<IndexItem[]> {
    const member = new Map<string, string[]>();
    for (const l of this.#lists) if (l.kind === 'collection') for (const id of l.items) member.set(id, [...(member.get(id) ?? []), l.id]);
    for (const types of [['Movie', 'Series'], ['Episode']] as const) {
      for (const lib of this.#watchable()) {
        if (types[0] === 'Episode' && lib.type === 'movies') continue;
        for (let startIndex = 0; ; ) {
          const page = await this.#client.items({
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
  /** Cards for ids from the index, in that order. Ids that are gone are left out. */
  async cards(ids: readonly string[]): Promise<Map<string, Card>> {
    const unknown = ids.filter((id) => !this.#items.has(id));
    if (unknown.length) this.#keep(await this.#client.itemsById(unknown.slice(0, 100), ['Overview', 'Genres']));
    return new Map(ids.flatMap((id) => {
      const item = this.#items.get(id);
      return item ? [[id, this.card(item)]] : [];
    }));
  }

  card(item: BaseItemDto): Card {
    const u = item.UserData;
    const state = withOverlay(
      {
        position: (u?.PlaybackPositionTicks ?? 0) / TICKS, played: u?.Played ?? false, favourite: u?.IsFavorite ?? false,
        ...(u?.LastPlayedDate ? { lastPlayed: u.LastPlayedDate } : {}),
      },
      this.#local && item.Id ? this.#overlay.get(item.Id) : undefined,
    );
    const id = item.Id ?? '';
    const primary = item.ImageTags?.['Primary'];
    const back = item.BackdropImageTags?.[0];
    const episode = item.Type === 'Episode';
    const still = episode && primary ? artUrl(id, 'Primary', primary) : back ? artUrl(id, 'Backdrop', back) : undefined;
    const series = episode && item.SeriesId ? this.#items.get(item.SeriesId) : undefined;
    const seriesCard = series ? this.card(series) : undefined;
    return {
      id,
      type: episode ? 'Episode' : item.Type === 'Series' ? 'Series' : 'Movie',
      title: item.Name ?? '',
      year: item.ProductionYear ?? undefined,
      duration: item.RunTimeTicks ? item.RunTimeTicks / TICKS : undefined,
      rating: item.CommunityRating ? Math.round(item.CommunityRating * 10) / 10 : undefined,
      genres: cleanGenres(item.Genres ?? []),
      overview: item.Overview ?? '',
      added: item.DateCreated ?? undefined,
      poster: episode ? seriesCard?.poster : primary ? artUrl(id, 'Primary', primary) : undefined,
      wide: still ?? seriesCard?.wide,
      ...state,
      seriesId: item.SeriesId ?? undefined,
      seriesTitle: item.SeriesName ?? undefined,
      season: item.ParentIndexNumber ?? undefined,
      episode: item.IndexNumber ?? undefined,
      unwatched: u?.UnplayedItemCount ?? undefined,
      ...(this.#hidden.get(id)?.hidden ? { hidden: true } : {}),
    };
  }

  /** From memory where possible, else one read. */
  async item(id: string): Promise<BaseItemDto> {
    const item = this.#items.get(id) ?? this.#keep(await this.#client.itemsById([id]))[0];
    if (!item) throw new Error('That title is not in the library any more');
    return item;
  }

  async episodes(seriesId: string): Promise<BaseItemDto[]> {
    if (!this.#items.has(seriesId)) this.#keep(await this.#client.itemsById([seriesId]));
    const page = await this.#client.items({
      libraryId: seriesId, types: ['Episode'], limit: 2000, fields: ['Overview'], sortBy: 'ParentIndexNumber,IndexNumber,SortName',
    });
    // Specials come last, so "next episode" does not start with them.
    const season = (e: BaseItemDto) => e.ParentIndexNumber || Infinity;
    return this.#keep(page.items).toSorted(
      (a, b) => (season(a) === season(b) ? 0 : season(a) - season(b)) || (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0),
    );
  }

  titles(): Card[] {
    return this.#titles.map((t) => this.card(this.#items.get(t.Id ?? '') ?? t));
  }
  get lists(): readonly ListCard[] {
    return this.#lists;
  }

  async view(): Promise<Library> {
    const finish = new Map<string, Card>();
    const next = new Map<string, Card>();
    const started: BaseItemDto[] = [];
    const following: BaseItemDto[] = [];
    for (const lib of this.#watchable()) {
      started.push(...this.#keep(await this.#client.resume(lib.id, ['Movie', 'Episode'], 50)));
      if (lib.type !== 'movies') following.push(...this.#keep(await this.#client.nextUp(lib.id, 30)));
    }
    const touched = this.#local ? this.#overlay.all() : [];
    const unknown = touched.map(([id]) => id).filter((id) => !this.#items.has(id));
    if (unknown.length) this.#keep(await this.#client.itemsById(unknown.slice(0, 100), ['Overview', 'Genres']));
    started.push(...touched.flatMap(([id]) => this.#items.get(id) ?? []));

    for (const item of started) {
      const c = this.card(item);
      if (!c.position || c.played) continue;
      if (c.type === 'Movie') finish.set(c.id, c);
      else if (c.type === 'Episode') {
        const key = c.seriesId ?? c.id;
        if ((next.get(key)?.lastPlayed ?? '') <= (c.lastPlayed ?? '')) next.set(key, c);
      }
    }
    // Series that move on because of something watched on this device.
    const moved = new Set(touched.flatMap(([, e]) => (e.seriesId && (e.played !== undefined) ? [e.seriesId] : [])));
    for (const item of following) {
      const c = this.card(item);
      if (!next.has(c.seriesId ?? c.id) && !moved.has(c.seriesId ?? '')) next.set(c.seriesId ?? c.id, c);
    }
    for (const seriesId of moved) {
      if (next.has(seriesId)) continue;
      const c = this.#after((await this.episodes(seriesId)).map((e) => this.card(e)));
      if (c) next.set(seriesId, c);
    }
    return {
      titles: this.titles(),
      finish: [...finish.values()],
      next: [...next.values()].toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? '')),
      lists: this.#lists,
      playlistsAvailable: this.#playlistsAvailable,
    };
  }

  /** The episode after the last one watched. Its date is that of the one before it, for ordering. */
  #after(episodes: Card[]): Card | undefined {
    const last = episodes.findLastIndex((e) => e.played);
    const card = last < 0 ? undefined : episodes.slice(last + 1).find((e) => !e.played);
    return card && { ...card, lastPlayed: episodes[last]?.lastPlayed };
  }

  async details(id: string): Promise<Details> {
    const [item] = this.#keep(
      await this.#client.itemsById([id], ['Overview', 'Genres', 'People', 'Studios', 'MediaSources', 'DateCreated']),
    );
    if (!item) throw new Error('That title is not in the library any more');
    const streams = item.MediaSources?.[0]?.MediaStreams ?? [];
    const names = (type: string) => streams.filter((s) => s.Type === type).map((s) => s.DisplayTitle ?? s.Language ?? 'Unknown');
    const video = streams.find((s) => s.Type === 'Video');
    return {
      card: this.card(item),
      people: (item.People ?? []).slice(0, 24).map((p) => ({
        name: p.Name ?? '',
        role: p.Role || (p.Type ?? ''),
        ...(p.Id && p.PrimaryImageTag && this.#client.approvals.image(p.Id, 'Primary', p.PrimaryImageTag)
          ? { photo: artUrl(p.Id, 'Primary', p.PrimaryImageTag) }
          : {}),
      })),
      studios: (item.Studios ?? []).flatMap((s) => s.Name ?? []),
      audio: names('Audio'),
      subtitles: names('Subtitle'),
      quality: [
        video?.Height ? `${video.Height}p` : '', CODECS[video?.Codec?.toLowerCase() ?? ''] ?? video?.Codec?.toUpperCase() ?? '',
        item.MediaSources?.[0]?.Container?.toUpperCase() ?? '',
      ].filter(Boolean).join(' · '),
      episodes: item.Type === 'Series' ? (await this.episodes(id)).map((e) => this.card(e)) : [],
      collections: this.#lists.filter((l) => l.kind === 'collection' && l.items.includes(id)),
    };
  }

  async listItems(id: string): Promise<Card[]> {
    const list = this.#lists.find((l) => l.id === id);
    if (!list) throw new Error('That list is not on the server any more');
    return list.items.flatMap((i) => {
      const item = this.#items.get(i);
      return item ? [this.card(item)] : [];
    });
  }

  #store(item: BaseItemDto, change: { position?: number; played?: boolean; favourite?: boolean }): void {
    if (item.Id) this.#overlay.change(item.Id, { ...change, ...(item.SeriesId ? { seriesId: item.SeriesId } : {}) });
  }
  #update(item: BaseItemDto, data: BaseItemDto['UserData']): void {
    if (item.Id) this.#items.set(item.Id, { ...item, UserData: { ...item.UserData, ...data } as NonNullable<BaseItemDto['UserData']> });
  }

  async setFavourite(id: string, favourite: boolean): Promise<void> {
    const item = await this.item(id);
    if (this.#local) this.#store(item, { favourite });
    else this.#update(item, await this.#client.setFavourite(id, favourite));
  }

  async setPlayed(id: string, played: boolean): Promise<void> {
    const item = await this.item(id);
    if (!this.#local) {
      this.#update(item, await this.#client.setPlayed(id, played));
      if (item.Type === 'Series') await this.episodes(id);
      return;
    }
    this.#store(item, { played, position: 0 });
    if (item.Type === 'Series') for (const e of await this.episodes(id)) this.#store(e, { played, position: 0 });
  }

  setHidden(id: string, hidden: boolean): void {
    this.#hidden.change(id, { hidden });
  }

  /** Take a title off Finish watching without marking it watched. */
  async clearPosition(id: string): Promise<void> {
    const item = await this.item(id);
    if (this.#local) this.#store(item, { position: 0 });
    else this.#update(item, await this.#client.setPlayed(id, false));
  }

  async record(id: string, position: number, duration: number, event: 'start' | 'tick' | 'stop'): Promise<void> {
    const item = await this.item(id);
    if (this.#local) {
      if (event !== 'start') this.#store(item, settle(position, duration));
      return;
    }
    const info = { ItemId: id, MediaSourceId: item.MediaSources?.[0]?.Id ?? id, PositionTicks: Math.round(position * TICKS) };
    if (event === 'start') await this.#client.reportStart({ ...info, CanSeek: true, PlayMethod: 'DirectStream' });
    else if (event === 'tick') await this.#client.reportProgress({ ...info, CanSeek: true, PlayMethod: 'DirectStream' });
    else {
      await this.#client.reportStopped(info);
      this.#keep(await this.#client.itemsById([id]));
    }
  }

  clearLocalChanges(): void {
    this.#overlay.clear();
  }
}
