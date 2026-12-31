import { cleanGenres, genresInTags, genresOf, settle, watchable as ofVideos, withGenre, withOverlay, type Card, type GenreChange, type LaterItem, type Library, type ListCard } from '@jellymind/app-logic';
import type { BaseItemDto, JellyfinClient } from '@jellymind/jellyfin';
import type { ListChange } from '@jellymind/agents/types';
import { artUrl } from './art.ts';
import { finishedIn, onDevice, type Marks, type ViewerData } from './viewer-data.ts';

const TICKS = 10_000_000;
const PAGE = 500;
/** For what a server does not tell of. */
const EPISODES_FOR = 5 * 60_000;
const SMART = /\s*\[smart\]\s*$/i;

const CODECS: Record<string, string> = { mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', h264: 'H.264', hevc: 'HEVC', vc1: 'VC-1' };

/** For Jellyfin, where it is the one that plays: with these it knows that a conversion is still wanted. */
export interface HowPlayed { session?: string; method?: 'DirectPlay' | 'DirectStream' | 'Transcode' }
export interface Person { name: string; role: string; photo?: string }
export interface Details {
  card: Card;
  people: Person[];
  studios: string[];
  audio: string[];
  subtitles: string[];
  quality: string;
  /** For a series, in order. */
  episodes: Card[];
  collections: ListCard[];
}

/** Reads the library, keeps it in memory, and applies what JellyMind keeps for the viewer. */
export class LibraryService {
  readonly #client: JellyfinClient;
  #data: ViewerData;
  readonly #items = new Map<string, BaseItemDto>();
  #titles: BaseItemDto[] = [];
  #lists: ListCard[] = [];
  #playlistsAvailable = false;
  /** Genres from the index, by title. */
  #matched: Record<string, string[]> = {};
  #libraries: { id: string; type: string | undefined }[] = [];
  /** While the library is read again: what the server has given since that began. */
  #seen: Set<string> | undefined;
  /** Which episodes a show has, for `episodeCards`. What was watched is not in it. */
  readonly #episodes = new Map<string, { ids: Promise<string[]>; at: number }>();

  constructor(client: JellyfinClient, data: Partial<ViewerData> = {}) {
    this.#client = client;
    this.#data = { ...onDevice(), ...data };
  }
  /** Moves to what is kept somewhere else. Read the lists again afterwards. */
  use(data: ViewerData): void {
    this.#data = data;
  }
  get #local(): boolean {
    return this.#client.mode.readOnly;
  }
  get localChanges(): number {
    return this.#local ? this.#data.marks.all().length : 0;
  }

  #keep(items: BaseItemDto[]): BaseItemDto[] {
    // Later answers may carry fewer fields, so they add to what is known instead of replacing it.
    for (const i of items) {
      if (!i.Id) continue;
      this.#items.set(i.Id, { ...this.#items.get(i.Id), ...i });
      this.#seen?.add(i.Id);
    }
    return items;
  }

  /** Reads everything, and forgets what the server no longer has. If that fails, what was known stays. */
  async load(): Promise<void> {
    this.#seen = new Set();
    try {
      await this.#load();
      for (const id of this.#items.keys()) if (!this.#seen.has(id)) this.#items.delete(id);
    } finally {
      this.#seen = undefined;
      this.#episodes.clear();
    }
  }
  async #load(): Promise<void> {
    this.#libraries = await this.#client.libraries();
    const titles: BaseItemDto[] = [];
    for (const lib of this.#watchable()) {
      for (let startIndex = 0; ; ) {
        const page = await this.#client.items({
          libraryId: lib.id, types: ['Movie', 'Series'], startIndex, limit: PAGE, fields: ['Overview', 'Genres', 'Tags', 'DateCreated'],
          sortBy: 'SortName',
        });
        for (const i of page.items) {
          // The server leaves out what is empty, so details that were taken away must not stay from before.
          const sources = this.#items.get(i.Id ?? '')?.MediaSources;
          if (i.Id) this.#items.set(i.Id, sources ? { MediaSources: sources } : {});
        }
        titles.push(...this.#keep(page.items));
        startIndex += page.items.length;
        if (!page.items.length || startIndex >= page.total) break;
      }
    }
    // A film in two libraries is one film.
    this.#titles = [...new Map(titles.map((t) => [t.Id, t])).values()];
    await this.reloadLists();
  }
  #watchable() {
    return ofVideos(this.#libraries);
  }

  async reloadLists(): Promise<void> {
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
    // Without the list of them, those JellyMind made can still be read one by one.
    const made = playlists ? [] : (await this.#client.itemsById([...this.#data.lists.onServer])).filter((p) => p.Type === 'Playlist');
    for (const p of [...(playlists ?? []), ...made]) if (p.Id) add('playlist', p, (await this.#client.playlistItems(p.Id)) ?? []);
    const here = this.#data.lists.all();
    const has = (id: string) => (this.#seen ?? this.#items).has(id);
    const unknown = [...new Set(here.flatMap((l) => l.items))].filter((id) => !has(id));
    for (let i = 0; i < unknown.length; i += 100) this.#keep(await this.#client.itemsById(unknown.slice(i, i + 100), ['Overview', 'Genres']));
    for (const l of here) {
      // Titles that left the library are skipped, and come back if they do.
      const items = l.items.filter(has);
      lists.push({ id: l.id, kind: l.kind, title: l.title, smart: false, local: true, items, art: items.flatMap((id) => this.known(id)?.poster ?? this.known(id)?.wide ?? []).slice(0, 4) });
    }
    this.#lists = lists;
  }

  /** What an index of this library is made from: its libraries, and the server's own collections. */
  get indexed(): { libraries: readonly { id: string; type: string | undefined }[]; collections: readonly ListCard[] } {
    return { libraries: this.#libraries, collections: this.#lists.filter((l) => l.kind === 'collection' && !l.local) };
  }
  /** Takes over the genres that the index matched. Answers whether that changed anything. */
  setMatched(matched: Record<string, string[]>): boolean {
    const now = () => this.titles().map((t) => t.genres.join()).join('\n');
    const before = now();
    this.#matched = matched;
    return now() !== before;
  }
  #genres(item: BaseItemDto, change?: GenreChange): Pick<Card, 'genres' | 'matched' | 'byHand'> {
    const listed = cleanGenres(item.Genres ?? []);
    return genresOf(listed, [...genresInTags(item.Tags ?? [], listed), ...(this.#matched[item.Id ?? ''] ?? [])], change);
  }
  /** From memory only. */
  known(id: string): Card | undefined {
    const item = this.#items.get(id);
    return item && this.card(item);
  }

  /** What may be done to the server's lists. */
  get rules(): { readOnly: boolean; collections: boolean } {
    return { readOnly: this.#local, collections: this.#libraries.some((l) => l.type === 'boxsets') };
  }
  /** Carries out an approved change and answers the list's id. Read the lists again afterwards. */
  async applyChange(c: ListChange): Promise<string> {
    const added = c.added.map((e) => e.id);
    const removed = c.removed.map((e) => e.id);
    if (c.local) {
      const list = this.#data.lists.all().find((l) => l.id === c.id);
      if (c.deleted) await this.#data.lists.delete(c.id);
      else if (c.created) return this.#data.lists.put({ kind: c.kind, title: c.title, items: added });
      else if (list) {
        const items = [...list.items.filter((id) => !removed.includes(id)), ...added.filter((id) => !list.items.includes(id))];
        const place = new Map(c.order?.map((id, i) => [id, i]));
        await this.#data.lists.put({ kind: c.kind, title: c.title, items: c.order ? items.toSorted((a, b) => (place.get(a) ?? Infinity) - (place.get(b) ?? Infinity) || 0) : items }, c.id);
      } else throw new Error('That list is not there any more');
      return c.id;
    }
    if (c.kind === 'collection') {
      if (c.created) return this.#client.createCollection(c.title, added);
      if (removed.length) await this.#client.removeFromCollection(c.id, removed);
      if (added.length) await this.#client.addToCollection(c.id, added);
      return c.id;
    }
    if (c.created) {
      const id = await this.#client.createPlaylist(c.title, added);
      await this.#data.lists.knows(id, true);
      return id;
    }
    if (c.deleted) {
      await this.#client.deletePlaylist(c.id);
      await this.#data.lists.knows(c.id, false);
      return c.id;
    }
    if (removed.length) await this.#client.removeFromPlaylist(c.id, removed);
    if (c.order) await this.#client.updatePlaylist(c.id, { ids: c.order });
    else if (added.length) await this.#client.addToPlaylist(c.id, added);
    if (c.renamedFrom !== undefined) await this.#client.updatePlaylist(c.id, { name: c.title });
    return c.id;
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
      this.#local && item.Id ? this.#data.marks.get(item.Id) : undefined,
    );
    const id = item.Id ?? '';
    const primary = item.ImageTags?.['Primary'];
    const back = item.BackdropImageTags?.[0];
    const episode = item.Type === 'Episode';
    const still = episode && primary ? artUrl(id, 'Primary', primary) : back ? artUrl(id, 'Backdrop', back) : undefined;
    const series = episode && item.SeriesId ? this.#items.get(item.SeriesId) : undefined;
    const mine = this.#data.ratings.get(id);
    const seriesCard = series ? this.card(series) : undefined;
    return {
      id,
      type: episode ? 'Episode' : item.Type === 'Series' ? 'Series' : 'Movie',
      title: item.Name ?? '',
      year: item.ProductionYear ?? undefined,
      duration: item.RunTimeTicks ? item.RunTimeTicks / TICKS : undefined,
      rating: item.CommunityRating ? Math.round(item.CommunityRating * 10) / 10 : undefined,
      ...(item.OfficialRating ? { certificate: item.OfficialRating } : {}),
      ...this.#genres(item, this.#data.genres.get(id)),
      overview: item.Overview ?? '',
      added: item.DateCreated ?? undefined,
      poster: episode ? seriesCard?.poster : primary ? artUrl(id, 'Primary', primary) : undefined,
      wide: still ?? seriesCard?.wide,
      ...state,
      seriesId: item.SeriesId ?? undefined,
      seriesTitle: item.SeriesName ?? undefined,
      season: item.ParentIndexNumber ?? undefined,
      episode: item.IndexNumber ?? undefined,
      // The server's count says nothing about a show marked in JellyMind.
      unwatched: (this.#local && this.#data.marks.get(id)?.played !== undefined ? undefined : u?.UnplayedItemCount) ?? undefined,
      ...(this.#data.hidden.get(id)?.hidden ? { hidden: true } : {}),
      ...(this.#data.later.has(id) ? { later: true } : {}),
      ...(mine ? { mine } : {}),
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

  /** The same as cards, asked for once until the library is read again. The cards are as fresh as any other. */
  async episodeCards(seriesId: string): Promise<Card[]> {
    let kept = this.#episodes.get(seriesId);
    if (!kept || Date.now() - kept.at > EPISODES_FOR) {
      const ids = this.episodes(seriesId).then((all) => all.flatMap((e) => e.Id ?? []));
      const mine = (kept = { ids, at: Date.now() });
      this.#episodes.set(seriesId, mine);
      ids.catch(() => this.#episodes.get(seriesId) === mine && this.#episodes.delete(seriesId));
    }
    return (await kept.ids).flatMap((id) => this.known(id) ?? []);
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
    const touched = this.#local ? this.#data.marks.all() : [];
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
    // Series that move on because of something marked in JellyMind.
    const moved = new Set(touched.flatMap(([, e]) => (e.seriesId && (e.played !== undefined) ? [e.seriesId] : [])));
    for (const item of following) {
      const c = this.card(item);
      if (!next.has(c.seriesId ?? c.id) && !moved.has(c.seriesId ?? '')) next.set(c.seriesId ?? c.id, c);
    }
    const seen = new Set(touched.flatMap(([, e]) => (e.seriesId && e.played ? [e.seriesId] : [])));
    for (const seriesId of moved) {
      // Cleared as a whole, so there is no last episode to go on from.
      if (next.has(seriesId) || (this.#data.marks.get(seriesId)?.played === false && !seen.has(seriesId))) continue;
      const c = this.#after((await this.episodes(seriesId)).map((e) => this.card(e)));
      if (c) next.set(seriesId, c);
    }
    // First, since titles that are done leave the queue here.
    const later = await this.#queue();
    return {
      titles: this.titles(),
      finish: [...finish.values()],
      next: [...next.values()].toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? '')),
      lists: this.#lists,
      later,
      playlistsAvailable: this.#playlistsAvailable,
      kept: this.#data.kept,
    };
  }

  /** Specials do not keep a show in the queue, unless it has nothing else. */
  async #parts(seriesId: string): Promise<Card[]> {
    const all = (await this.episodes(seriesId)).map((e) => this.card(e));
    const regular = all.filter((e) => e.season);
    return regular.length ? regular : all;
  }
  /** The Watch later queue. Whatever has been watched, here or in another app, is taken off it. */
  async #queue(): Promise<LaterItem[]> {
    const entries = this.#data.later.all();
    const unknown = entries.map((e) => e.id).filter((id) => !this.#items.has(id));
    for (let i = 0; i < unknown.length; i += 100) this.#keep(await this.#client.itemsById(unknown.slice(i, i + 100), ['Overview', 'Genres']));
    const done: string[] = [];
    const items = await Promise.all(entries.map(async ({ id, again }): Promise<LaterItem[]> => {
      const card = this.known(id);
      // Gone from the library. It comes back if the title does.
      if (!card) return [];
      if (card.type !== 'Series') {
        if (!card.played || again) return [{ card, ids: [id] }];
        done.push(id);
        return [];
      }
      const parts = await this.#parts(id);
      const [next, ...rest] = parts.filter((e) => (again ? !again.includes(e.id) : !e.played));
      if (next) return [{ card, next, ids: [next, ...rest].map((e) => e.id) }];
      if (parts.length) done.push(id);
      return parts.length ? [] : [{ card, ids: [] }];
    }));
    // Only tidying up. The next look does it again.
    if (done.length) await Promise.resolve(this.#data.later.remove(done)).catch(() => {});
    return items.flat();
  }
  async setLater(id: string, on: boolean, place?: number): Promise<void> {
    if (!on) return this.#data.later.remove([id]);
    const card = this.card(await this.item(id));
    const parts = card.type === 'Series' ? await this.#parts(id) : [card];
    const kept = this.#data.later.all().find((e) => e.id === id);
    await this.#data.later.put(kept ?? { id, ...(parts.length && parts.every((c) => c.played) ? { again: [] } : {}) }, place);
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
    if (!list) throw new Error('That list is not there any more');
    return list.items.flatMap((i) => {
      const item = this.#items.get(i);
      return item ? [this.card(item)] : [];
    });
  }

  async #store(item: BaseItemDto, change: { position?: number; played?: boolean; favourite?: boolean }): Promise<void> {
    if (item.Id) await this.#data.marks.change(item.Id, { ...change, ...(item.SeriesId ? { seriesId: item.SeriesId } : {}) });
  }
  /** The server leaves out a date that is not set, so the old one goes first. */
  #update(item: BaseItemDto, data: BaseItemDto['UserData']): void {
    if (item.Id) this.#items.set(item.Id, { ...item, UserData: { ...item.UserData, LastPlayedDate: undefined, ...data } as NonNullable<BaseItemDto['UserData']> });
  }

  async setFavourite(id: string, favourite: boolean): Promise<void> {
    const item = await this.item(id);
    if (this.#local) await this.#store(item, { favourite });
    else this.#update(item, await this.#client.setFavourite(id, favourite));
  }

  async setPlayed(id: string, played: boolean): Promise<void> {
    const item = await this.item(id);
    await this.#mark(item, id, played);
    if (played) await finishedIn(this.#data.later, id, item.SeriesId);
  }
  async #mark(item: BaseItemDto, id: string, played: boolean): Promise<void> {
    if (!this.#local) {
      this.#update(item, await this.#client.setPlayed(id, played));
      if (item.Type === 'Series') await this.episodes(id);
      return;
    }
    const parts = item.Type === 'Series' ? [item, ...(await this.episodes(id))] : [item];
    await this.#data.marks.changeAll(parts.flatMap((e) => (e.Id ? [[e.Id, { played, position: 0, ...(e.SeriesId ? { seriesId: e.SeriesId } : {}) }] as const] : [])));
  }

  /**
   * Forgets that movies and shows were watched or started. Saved titles, ratings and lists stay.
   * Answers how many were cleared: it stops at the first the server refuses.
   */
  async clearHistory(ids: readonly string[]): Promise<number> {
    if (this.#local) {
      const cleared = { played: false, position: 0 };
      const changes: Parameters<Marks['changeAll']>[0][number][] = [];
      for (const id of ids) {
        changes.push([id, cleared]);
        if ((await this.item(id)).Type === 'Series') for (const e of await this.episodes(id)) if (e.Id) changes.push([e.Id, { ...cleared, seriesId: id }]);
      }
      await this.#data.marks.changeAll(changes);
      return ids.length;
    }
    const done = new Set<string>();
    let problem: unknown;
    for (const id of ids) {
      try {
        await this.#client.setPlayed(id, false);
        done.add(id);
      } catch (e) {
        problem = e;
        break;
      }
    }
    if (!done.size) throw problem;
    // Read again: a show's episodes were cleared with it, and playlists show them.
    const stale = [...this.#items.values()].flatMap((i) => (i.Id && (done.has(i.Id) || done.has(i.SeriesId ?? '')) ? [i.Id] : []));
    for (let i = 0; i < stale.length; i += 100) this.#keep(await this.#client.itemsById(stale.slice(i, i + 100)));
    return done.size;
  }

  async setHidden(id: string, hidden: boolean): Promise<void> {
    await this.#data.hidden.change(id, { hidden });
  }
  /** Stars, 1 to 5, or none. Jellyfin is not told: its own ratings are for everyone. */
  async setRating(id: string, stars: number | undefined): Promise<void> {
    await this.#data.ratings.set(id, stars);
  }

  /** Puts a genre on a title, or takes it away, for this viewer. Jellyfin is not told: its genres are for everyone. */
  async setGenre(id: string, genre: string, on: boolean): Promise<void> {
    const { genres } = this.#genres(await this.item(id));
    if (on && !genres.includes(genre) && !this.titles().some((t) => t.genres.includes(genre) || t.byHand?.removed.includes(genre))) throw new Error(`Your library has no genre “${genre}”`);
    await this.#data.genres.set(id, withGenre(this.#data.genres.get(id), genre, on, genres.includes(genre)));
  }
  /** Back to an earlier change, or without one to the genres the title came with. */
  async setGenres(id: string, change: GenreChange | undefined): Promise<void> {
    await this.#data.genres.set(id, change);
  }
  async clearGenres(): Promise<void> {
    await this.#data.genres.clear();
  }

  /** Take a title off Finish watching without marking it watched. */
  async clearPosition(id: string): Promise<void> {
    const item = await this.item(id);
    if (this.#local) await this.#store(item, { position: 0 });
    else this.#update(item, await this.#client.setPlayed(id, false));
  }

  /** True when something in the Watch later queue was finished. */
  async record(id: string, position: number, duration: number, event: 'start' | 'tick' | 'stop', how: HowPlayed = {}): Promise<boolean> {
    const item = await this.item(id);
    await this.#report(item, id, position, duration, event, how);
    return event === 'stop' && !!settle(position, duration).played && finishedIn(this.#data.later, id, item.SeriesId);
  }
  async #report(item: BaseItemDto, id: string, position: number, duration: number, event: 'start' | 'tick' | 'stop', { session, method = 'DirectStream' }: HowPlayed): Promise<void> {
    if (this.#local) {
      if (event !== 'start') await this.#store(item, settle(position, duration));
      return;
    }
    const info = { ItemId: id, MediaSourceId: item.MediaSources?.[0]?.Id ?? id, PositionTicks: Math.round(position * TICKS), ...(session ? { PlaySessionId: session } : {}) };
    if (event === 'start') await this.#client.reportStart({ ...info, CanSeek: true, PlayMethod: method });
    else if (event === 'tick') await this.#client.reportProgress({ ...info, CanSeek: true, PlayMethod: method });
    else {
      await this.#client.reportStopped(info);
      this.#keep(await this.#client.itemsById([id]));
    }
  }

  async clearLocalChanges(): Promise<void> {
    await this.#data.marks.clear();
  }
}
