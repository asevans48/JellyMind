import { channelFor, entriesAfter, facts, filterCards, historyOf, homeRows, laterLine, leavesOut, newSeed, plain, related, search, settle, tasteOf, wordsFor, type Card, type ChannelDraft, type HomeParts, type Library, type ListCard, type Row } from '@jellymind/app-logic';
import type { JellyfinClient } from '@jellymind/jellyfin';
import {
  artOf, ask, askAs, ChannelService, inMemory, keepAs, LibraryService, onDevice, RemoteIndex, ServerData, think, titlesFor,
  type Ask, type ChannelCard, type ChannelPage, type ChannelSearch, type Copy, type Details, type KeptFile, type Match,
} from '@jellymind/viewer';
import type { Connection } from './connect.ts';
import { nameOf } from './editor.ts';
import { openFilm, type Film, type Moment, type OnAir } from './film.ts';
import { Friendly } from './problems.ts';
import type { Seeker } from './search.ts';
import { showOf } from './title.ts';

/** How often the JellyMind server is asked what other devices changed. */
const KEPT_EVERY_MS = 60_000;
/** Coming back to the app after this long reads the library again. */
const STALE_MS = 10 * 60_000;
/** Jellyfin makes pictures in these widths, so that it has few to keep. */
const WIDTHS = [300, 500, 800, 1920];
const ALIKE = 14;
/** Titles of a channel that are asked for with each. One is enough, and the rest is for when the next cannot be read. */
const AHEAD = 6;
/** A row on a page. The rest of a longer one is behind "See all": nobody presses Right thirty times. */
const ALONG = 12;
/** Fewer than this are on the screen anyway, or nearly. */
const FEW = 6;

/** Titles that a channel from a search starts from, when none fits its words. */
const STARTS = 4;
/** What the viewer is not interested in is on no channel. */
export const mayStart = (c: Card): boolean => c.type !== 'Episode' && !c.hidden;

/** Tiles that open a list of titles. */
export interface ListRow { id: string; title: string; reason?: string; lists: ListCard[] }
/** Titles, with what else a page on a television needs to know of them. */
export interface TitleRow extends Row {
  /** How many there are behind "See all", when that shows more than the row does or in one look. */
  all?: number;
  /** Select opens the page of a title even in a landscape row, where it would play it otherwise. */
  opens?: boolean;
  /** Under a card, by its id, instead of the usual line. */
  lines?: Record<string, string>;
}
/** Nothing yet, and how to change that. */
export interface EmptyRow { id: string; title: string; empty: string }
export type HomeRow = TitleRow | ListRow | EmptyRow;
export interface HomeView {
  hero: Card | undefined;
  heroWhy: string;
  rows: HomeRow[];
}

/** The rows of Home, with the viewer's lists where the desktop has them too. */
export function homeOf(library: Library, now: number, parts?: HomeParts): HomeView {
  const { hero, heroWhy, rows } = homeRows(library, now, parts);
  const playlists: ListRow = { id: 'playlists', title: 'Your playlists', lists: listsOf(library, 'playlist') };
  const collections: ListRow = { id: 'collections', title: 'Collections', lists: listsOf(library, 'collection') };
  const all: HomeRow[] = rows.flatMap((r, i) => [
    r, ...(i === Math.min(3, rows.length - 1) && playlists.lists.length ? [playlists] : []), ...(i === Math.min(5, rows.length - 1) && collections.lists.length ? [collections] : []),
  ]);
  return { hero, heroWhy, rows: all };
}

const listsOf = (library: Library, kind: ListCard['kind']) => library.lists.filter((l) => l.kind === kind && l.items.length);
/** As much of a row as fits a page, and how many there are of it in all. */
export const along = (row: TitleRow, all = row.cards.length): TitleRow => (all > FEW ? { ...row, cards: row.cards.slice(0, ALONG), all } : row);
/** The row with what the viewer is not interested in. It is on no page by itself. */
export const HIDDEN = 'hidden';
/** Every title behind "See all" of a row on Home. Those of a genre or a theme are all there are of it, watched ones too. */
export function wholeOf(library: Library, rows: readonly HomeRow[], id: string, parts?: HomeParts): TitleRow | undefined {
  if (id === HIDDEN) return { id, title: 'Not suggested to you', shape: 'poster', cards: library.titles.filter((c) => c.hidden) };
  const row = rows.find((r): r is TitleRow => r.id === id && 'cards' in r);
  const titles = library.titles.filter((c) => !c.hidden);
  if (id.startsWith('genre:')) {
    const genre = id.slice('genre:'.length);
    return { id, title: genre, shape: 'poster', cards: filterCards(titles, { genres: [genre], sort: 'rating' }) };
  }
  const theme = id.startsWith('theme:') ? parts?.themes.find((t) => t.id === id.slice('theme:'.length)) : undefined;
  if (theme) {
    const inside = new Set(theme.items);
    return { id, title: theme.name, shape: 'poster', cards: titles.filter((c) => inside.has(c.id)), ...(theme.description ? { reason: theme.description } : {}) };
  }
  return row;
}

/** My list, as on the desktop: what was saved, also when it is not to be suggested, the queue in its order, and the viewer's lists. */
export function mineOf(library: Library): HomeRow[] {
  const saved = library.titles.filter((c) => c.favourite);
  const unseen = saved.filter((c) => !c.played).length;
  const [playlists, collections] = [listsOf(library, 'playlist'), listsOf(library, 'collection')];
  return [
    saved.length ? { id: 'mine', title: 'My list', reason: `${saved.length} saved, ${unseen ? `${unseen} not watched yet` : 'all watched'}`, shape: 'poster', cards: saved }
      : { id: 'mine', title: 'My list', empty: 'Nothing saved yet. “My list” on the page of a movie or show keeps it here.' },
    library.later.length
      ? { id: 'queue', title: 'Watch later', reason: 'Your queue, in order. Titles leave once you finish them', shape: 'wide', opens: true, cards: library.later.map((l) => l.card), lines: Object.fromEntries(library.later.map((l) => [l.card.id, laterLine(l)])) }
      : { id: 'queue', title: 'Watch later', empty: 'Nothing to watch later yet. “Watch later” on any title puts it in this queue.' },
    playlists.length ? { id: 'playlists', title: 'Your playlists', lists: playlists } : { id: 'playlists', title: 'Your playlists', empty: library.playlistsAvailable ? 'You have no playlists with movies or shows yet.' : 'Jellyfin does not let this app list its playlists. Those made in JellyMind are shown here.' },
    ...(collections.length ? [{ id: 'collections', title: 'Collections', lists: collections }] : []),
  ];
}

/** Someone who is signed in: their library, and what is kept for them on the JellyMind server. */
export class Viewer {
  readonly name: string;
  readonly server: Connection['server'];
  readonly readOnly: boolean;
  readonly #client: JellyfinClient;
  readonly #library: LibraryService;
  readonly #data: ServerData;
  readonly #ask: Ask;
  readonly #index: RemoteIndex;
  readonly #channels: ChannelService;
  /** Who plays in or made a title whose page was opened. The library itself is read without that. */
  readonly #people = new Map<string, string[]>();
  readonly #listeners = new Set<() => void>();
  #view: Library | undefined;
  #parts: HomeParts | undefined;
  /** Whole rows, before they are cut to what fits. */
  #rows: readonly HomeRow[] = [];
  #home: HomeView = { hero: undefined, heroWhy: '', rows: [] };
  #mine: HomeRow[] = [];
  /** The suggestion of a day stays when it is saved from Home. Otherwise the next one would slip under the viewer's button. */
  #today: { day: string; id: string; why: string } | undefined;
  #read = 0;
  #closed = false;
  readonly #ended = new AbortController();
  #refreshing: Promise<void> | undefined;
  #again = false;
  /** What JellyMind's own rows could not be had for. */
  problem: string | undefined;
  /** Hears of something that went wrong in the background, in words. */
  tell: (text: string) => void = () => {};

  private constructor(client: JellyfinClient, c: Connection, copy: KeptFile<Copy>) {
    this.#client = client;
    this.name = c.username;
    this.server = c.server;
    this.readOnly = c.readOnly;
    const who = { token: c.token, userId: c.userId };
    this.#ask = keepAs(c.server.url, who);
    this.#index = new RemoteIndex(askAs(c.server.url, who, this.#ended.signal));
    // Nothing is kept on a television by itself, so there is nothing for the server to take over.
    this.#data = new ServerData({ ask: this.#ask, local: onDevice(), file: copy });
    this.#library = new LibraryService(client, this.#data);
    const usable = () => this.#index.state?.usable ?? false;
    this.#channels = new ChannelService(
      this.#library, this.#data.channels, async (id, atLeast) => (usable() ? this.#index.standouts(id, atLeast) : undefined), async (text) => (usable() ? titlesFor(this.#index, text) : undefined),
    );
  }
  /** Reads the library. Fails when Jellyfin does not answer or does not accept the sign-in. */
  static async open(client: JellyfinClient, c: Connection, copy: KeptFile<Copy> = inMemory()): Promise<Viewer> {
    await client.connect();
    const viewer = new Viewer(client, c, copy);
    // Without an answer the copy from last time is shown.
    await viewer.#data.refresh().catch(() => {});
    await viewer.#load();
    viewer.#data.watch((what) => void (async () => {
      if (what === 'lists') await viewer.#library.reloadLists();
      await viewer.refresh();
    })().catch(() => {}), KEPT_EVERY_MS);
    return viewer;
  }
  async #load(): Promise<void> {
    await this.#library.load();
    this.#library.setMatched(await this.#index.genres().catch(() => ({})));
    this.#read = Date.now();
    await this.#show();
  }
  /** First what Jellyfin knows, then what the JellyMind server adds to it. */
  async #show(): Promise<void> {
    const view = await this.#library.view();
    this.#view = view;
    // Channels and searches depend on what the index can do by now.
    await this.#index.check().catch(() => {});
    // The first time there is nothing to show until the server has said what it knows.
    if (this.#today) this.#compose();
    try {
      this.#parts = (await this.#ask<HomeParts | undefined>('POST', 'home', tasteOf(view, Date.now()))) ?? this.#parts;
      this.problem = undefined;
    } catch (e) {
      this.problem = (e as Error).message;
    }
    this.#compose();
    const { hero, heroWhy } = this.#home;
    this.#today = hero && { day: new Date().toDateString(), id: hero.id, why: heroWhy };
  }
  #compose(): void {
    if (this.#closed || !this.#view) return;
    this.#home = homeOf(this.#view, Date.now(), this.#parts);
    const kept = this.#today?.day === new Date().toDateString() ? this.#today : undefined;
    const hero = kept && this.card(kept.id);
    if (kept && hero && !hero.played && !hero.hidden) this.#home = { ...this.#home, hero, heroWhy: kept.why };
    this.#rows = this.#home.rows;
    this.#home = { ...this.#home, rows: this.#rows.map((r) => ('cards' in r ? along(r, this.#whole(r.id)?.cards.length) : r)) };
    this.#mine = mineOf(this.#view).map((r) => ('cards' in r ? along(r) : r));
    for (const f of this.#listeners) f();
  }
  #whole(id: string): TitleRow | undefined {
    if (!this.#view) return undefined;
    const mine = id === 'mine' || id === 'queue';
    return wholeOf(this.#view, mine ? mineOf(this.#view) : this.#rows, id, this.#parts);
  }
  /** Everything as it is now. Asked for while that is being done, it is done once more after. */
  refresh(): Promise<void> {
    if (this.#refreshing) {
      this.#again = true;
      return this.#refreshing;
    }
    this.#refreshing = (async () => {
      do {
        this.#again = false;
        await this.#show();
      } while (this.#again && !this.#closed);
    })().finally(() => (this.#refreshing = undefined));
    return this.#refreshing;
  }
  /** The app is on the screen again. */
  async back(): Promise<void> {
    this.#data.look();
    if (Date.now() - this.#read > STALE_MS) await this.#load();
    else await this.refresh();
  }

  home = (): HomeView => this.#home;
  mine = (): readonly HomeRow[] => this.#mine;
  /** Everything in a row of Home or of My list. */
  row = (id: string): TitleRow | undefined => this.#whole(id);
  titles = (): Card[] => this.#library.titles().filter((c) => !c.hidden);
  subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };
  card = (id: string): Card | undefined => this.#library.known(id);
  list = (id: string): ListCard | undefined => this.#library.lists.find((l) => l.id === id);
  listItems = (id: string): Promise<Card[]> => this.#library.listItems(id);
  /** What Continue watching has for a show. */
  nextOf = (seriesId: string): Card | undefined => this.#view?.next.find((c) => c.seriesId === seriesId);
  details = async (id: string): Promise<Details> => {
    const details = await this.#library.details(id);
    this.#people.set(id, details.people.map((p) => p.name));
    return details;
  };

  /** More like this from the JellyMind server, or else from the genres. */
  async alike(card: Card): Promise<Row> {
    try {
      const found = await this.#index.similar(card.id, ALIKE);
      const cards = [...(await this.#library.cards(found.map((f) => f.id))).values()];
      if (cards.length) return { id: 'related', title: 'More like this', shape: 'poster', cards };
    } catch {
      // The genres do without it.
    }
    return { id: 'related', title: 'In the same genres', shape: 'poster', cards: related(this.#library.titles(), card, 6) };
  }

  /** What a search asks, and where. */
  readonly seeker: Seeker = {
    here: (text) => this.#here(text),
    able: () => this.#index.check(),
    ask: (text, signal, how) => ask(this.#index.during(signal), this.#library, text, how),
    think: (text, signal, before) => think(this.#index.during(signal), this.#library, text, before),
  };
  /** The same among these titles only, which the page that shows them knows. */
  seekerIn = (cards: () => readonly Card[]): Seeker => {
    const within = () => cards().map((c) => c.id);
    return {
      here: (text) => search(cards(), text).map((card) => ({ card })),
      able: () => this.#index.check(),
      ask: (text, signal, how) => ask(this.#index.during(signal), this.#library, text, { ...how, within: within() }),
      think: (text, signal, before) => think(this.#index.during(signal), this.#library, text, before, within()),
    };
  };
  /** By name, genre and description, and by the people of what was looked at. Asks nobody. */
  #here(text: string): Match[] {
    // Also what is not to be suggested: whoever types its name wants it.
    const titles = this.#library.titles();
    const found = search(titles, text).map((card): Match => ({ card }));
    const name = plain(text).trim();
    if (name.length < 3) return found;
    const already = new Set(found.map((m) => m.card.id));
    return [...found, ...titles.flatMap((card): Match[] => {
      const person = already.has(card.id) ? undefined : this.#people.get(card.id)?.find((p) => plain(p).includes(name));
      return person ? [{ card, why: `With ${person}` }] : [];
    })];
  }

  channels = (): Promise<ChannelCard[]> => this.#channels.list();
  channel = (id: string, entries: number): Promise<ChannelPage | undefined> => this.#channels.page(id, entries);
  findChannels = (text: string): Promise<ChannelSearch> => this.#channels.search(text);
  /** A channel that starts from one title and fills itself with what is like it. Answers its id. The one there is already is not made twice. */
  startChannel = ({ id, title }: Card): Promise<string> => this.#startFrom({ title: title.slice(0, 100), seed: newSeed(), items: [id], alike: true });
  /** The same from what a search found: from the titles that fit its words best, of those on the page. */
  async channelFrom(text: string, found: readonly Card[]): Promise<string> {
    const among = found.filter(mayStart);
    const best = await this.#channels.seedsFor(text, among);
    // The language model, or the name of an actor, can find what the words alone do not.
    const items = (best.length ? best : among.slice(0, STARTS)).map((c) => c.id);
    if (!items.length) throw new Friendly('There is nothing here that a channel could start from');
    return this.#startFrom(channelFor(text, items));
  }
  async #startFrom(draft: ChannelDraft): Promise<string> {
    const items = new Set(draft.items);
    const same = this.#data.channels.all().find((c) => c.alike && !c.unwatched && c.items?.length === items.size && c.items.every((i) => items.has(i)));
    return same?.id ?? this.#channels.save(draft);
  }
  /** One that the viewer may rename and delete, or undefined: not one made for them, nor another viewer's. */
  own(id: string): { title: string; shared: boolean; /** What its rules let on it, and what it leaves out. */ words: string } | undefined {
    const kept = this.#channels.kept().find((c) => c.id === id);
    const channel = this.#channels.one(id);
    return kept && channel && !kept.locked ? { title: kept.title, shared: kept.shared, words: facts(channel.rules && wordsFor(channel.rules), leavesOut(channel)) } : undefined;
  }
  /** One of those as it is, to be changed. */
  draft = (id: string): ChannelDraft | undefined => (this.own(id) ? this.#channels.one(id) : undefined);
  /** What would be on it now. */
  preview = (draft: ChannelDraft): Promise<Card[]> => this.#channels.preview(draft);
  /** Keeps a channel that was made or changed, for everyone when `shared` says so. Answers its id. */
  async saveChannel(draft: ChannelDraft, shared: boolean): Promise<string> {
    if (draft.id && !this.#channels.one(draft.id)) throw new Friendly('That channel is not there any more');
    return this.#channels.save({ ...draft, title: nameOf(draft) }, shared);
  }
  /** Whether a channel is still kept. The guide is read again only a moment after one was deleted. */
  kept = (id: string): boolean => !!this.#channels.one(id);
  async renameChannel(id: string, title: string): Promise<void> {
    const now = this.#channels.one(id);
    if (!now) throw new Friendly('That channel is not there any more');
    await this.#channels.save({ ...now, title: title.trim() });
  }
  removeChannel = (id: string): Promise<void> => this.#channels.remove(id);
  /** What a film on a channel does besides: the channel moves on with it. A place that is lost is no reason to stop a film. */
  #onAir(on: OnAir, itemId: string, duration: number): { channel: NonNullable<Film['channel']>; note(position: number, moment: Moment): void; over(): void } {
    const told = new Set<Moment>();
    let lost: unknown;
    const noted = (work: Promise<void>) => void work.catch((e: unknown) => (lost = e));
    return {
      note: (position, moment) => {
        // Telling Jellyfin may take a second try. The channel is told once.
        if (moment === 'tick' || told.has(moment)) return;
        told.add(moment);
        if (moment === 'start') noted(this.#channels.started(on, itemId));
        else if (settle(position, duration).played) noted(this.#channels.finished(on.id, itemId));
      },
      over: () => {
        if (lost) this.tell('The place on this channel could not be kept');
        lost = undefined;
      },
      channel: {
        title: on.title,
        follows: async () => entriesAfter((await this.#channels.page(on.id, AHEAD))?.lineup ?? [], { id: itemId, round: on.round }).map((card) => ({ card, on: { ...on, round: card.round } })),
      },
    };
  }

  /** A title to be played. For a show, the episode that is next. With `on` it is what a channel plays. */
  async film(id: string, fromStart: boolean, on?: OnAir): Promise<Film> {
    const similar = async (about: string) => (await this.#index.similar(about, 40)).map((f) => f.id);
    let playing = id;
    if (this.card(id)?.type === 'Series') {
      const { next } = showOf((await this.details(id)).episodes, this.nextOf(id));
      if (!next) throw new Friendly('This show has no episodes yet');
      playing = next.id;
    }
    const film = await openFilm(this.#client, this.#library, playing, { similar, fromStart });
    const air = on && this.#onAir(on, playing, film.duration);
    return {
      ...film,
      ...(air ? { channel: air.channel } : {}),
      record: async (position, moment, plan) => {
        air?.note(position, moment);
        await film.record(position, moment, plan);
        if (moment !== 'stop') return;
        air?.over();
        this.#later();
      },
    };
  }

  /** On Jellyfin, or on the JellyMind server while Jellyfin may not be changed. */
  async setFavourite(id: string, on: boolean): Promise<void> {
    await this.#library.setFavourite(id, on);
    this.#later();
  }
  async setLater(id: string, on: boolean): Promise<void> {
    await this.#library.setLater(id, on);
    this.#later();
  }
  /**
   * Answers where in Watch later it was, as what is watched leaves the queue. With `spot` it goes back there: the viewer
   * pressed the wrong button.
   */
  async setPlayed(id: string, on: boolean, spot = -1): Promise<number> {
    const was = this.#view?.later.findIndex((l) => l.card.id === id) ?? -1;
    await this.#library.setPlayed(id, on);
    if (!on && spot >= 0) await this.#library.setLater(id, true, spot);
    this.#later();
    return was;
  }
  /** Stars, 1 to 5, or none. Kept by JellyMind, as Jellyfin's own ratings are for everyone. */
  async setRating(id: string, stars: number | undefined): Promise<void> {
    await this.#library.setRating(id, stars);
    this.#later();
  }
  /** Not suggested any more, or again. */
  async setHidden(id: string, on: boolean): Promise<void> {
    await this.#library.setHidden(id, on);
    this.#later();
  }
  /** Movies and shows watched or started. */
  history = (): Card[] => (this.#view ? historyOf(this.#view, {}, Date.now()) : []);
  /** Takes one title out of it, a show with all its episodes. Done once the history is read again. */
  async forget(id: string): Promise<void> {
    await this.#library.clearHistory([id]);
    await this.refresh().catch(() => {});
  }
  /** Forgets all of that. Answers how many were cleared: Jellyfin can refuse on the way. */
  async clearHistory(): Promise<{ cleared: number; of: number }> {
    const ids = this.history().map((c) => c.id);
    const cleared = ids.length ? await this.#library.clearHistory(ids) : 0;
    this.#later();
    return { cleared, of: ids.length };
  }
  /** The change itself was made, so rows that cannot be read again are no reason to say it was not. */
  #later(): void {
    void this.refresh().catch(() => {});
  }

  /** The address of a picture, at the width it is shown in. Only for pictures that Jellyfin named itself. */
  picture = (art: string | undefined, pixels: number): string | undefined => {
    const named = art === undefined ? undefined : artOf(art);
    return named && this.#client.imageUrlFor(named.id, named.type, named.tag, WIDTHS.find((w) => w >= pixels) ?? 1920);
  };

  close(): void {
    this.#closed = true;
    this.#ended.abort();
    this.#listeners.clear();
    this.#data.close();
  }
}
