import { homeRows, related, tasteOf, type Card, type HomeParts, type Library, type ListCard, type Row } from '@jellymind/app-logic';
import type { JellyfinClient } from '@jellymind/jellyfin';
import { artOf, inMemory, keepAs, LibraryService, onDevice, ServerData, type Ask, type Copy, type Details, type KeptFile } from '@jellymind/viewer';
import type { Connection } from './connect.ts';
import { openFilm, type Film } from './film.ts';
import { Friendly } from './problems.ts';
import { showOf } from './title.ts';

/** How often the JellyMind server is asked what other devices changed. */
const KEPT_EVERY_MS = 60_000;
/** Coming back to the app after this long reads the library again. */
const STALE_MS = 10 * 60_000;
/** Jellyfin makes pictures in these widths, so that it has few to keep. */
const WIDTHS = [300, 500, 800, 1920];
const ALIKE = 14;

/** Tiles that open a list of titles. */
export interface ListRow { id: string; title: string; reason?: string; lists: ListCard[] }
export type HomeRow = Row | ListRow;
export interface HomeView {
  hero: Card | undefined;
  heroWhy: string;
  rows: HomeRow[];
}

/** The rows of Home, with the viewer's lists where the desktop has them too. */
export function homeOf(library: Library, now: number, parts?: HomeParts): HomeView {
  const { hero, heroWhy, rows } = homeRows(library, now, parts);
  const lists = (kind: ListCard['kind']) => library.lists.filter((l) => l.kind === kind && l.items.length);
  const playlists: ListRow = { id: 'playlists', title: 'Your playlists', lists: lists('playlist') };
  const collections: ListRow = { id: 'collections', title: 'Collections', lists: lists('collection') };
  const all: HomeRow[] = rows.flatMap((r, i) => [
    r, ...(i === Math.min(3, rows.length - 1) && playlists.lists.length ? [playlists] : []), ...(i === Math.min(5, rows.length - 1) && collections.lists.length ? [collections] : []),
  ]);
  return { hero, heroWhy, rows: all };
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
  readonly #listeners = new Set<() => void>();
  #view: Library | undefined;
  #parts: HomeParts | undefined;
  #home: HomeView = { hero: undefined, heroWhy: '', rows: [] };
  /** The suggestion of a day stays when it is saved from Home. Otherwise the next one would slip under the viewer's button. */
  #today: { day: string; id: string; why: string } | undefined;
  #read = 0;
  #closed = false;
  #refreshing: Promise<void> | undefined;
  #again = false;
  /** What JellyMind's own rows could not be had for. */
  problem: string | undefined;

  private constructor(client: JellyfinClient, c: Connection, copy: KeptFile<Copy>) {
    this.#client = client;
    this.name = c.username;
    this.server = c.server;
    this.readOnly = c.readOnly;
    this.#ask = keepAs(c.server.url, { token: c.token, userId: c.userId });
    // Nothing is kept on a television by itself, so there is nothing for the server to take over.
    this.#data = new ServerData({ ask: this.#ask, local: onDevice(), file: copy });
    this.#library = new LibraryService(client, this.#data);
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
    this.#library.setMatched(await this.#ask<Record<string, string[]>>('GET', 'genres').catch(() => ({})));
    this.#read = Date.now();
    await this.#show();
  }
  /** First what Jellyfin knows, then what the JellyMind server adds to it. */
  async #show(): Promise<void> {
    const view = await this.#library.view();
    this.#view = view;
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
    if (kept && hero && !hero.played) this.#home = { ...this.#home, hero, heroWhy: kept.why };
    for (const f of this.#listeners) f();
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
  subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };
  card = (id: string): Card | undefined => this.#library.known(id);
  list = (id: string): ListCard | undefined => this.#library.lists.find((l) => l.id === id);
  listItems = (id: string): Promise<Card[]> => this.#library.listItems(id);
  /** What Continue watching has for a show. */
  nextOf = (seriesId: string): Card | undefined => this.#view?.next.find((c) => c.seriesId === seriesId);
  details = (id: string): Promise<Details> => this.#library.details(id);

  /** More like this from the JellyMind server, or else from the genres. */
  async alike(card: Card): Promise<Row> {
    try {
      const found = await this.#ask<{ id: string }[]>('GET', `similar?${new URLSearchParams({ id: card.id, limit: String(ALIKE) })}`);
      const cards = [...(await this.#library.cards(found.map((f) => f.id))).values()];
      if (cards.length) return { id: 'related', title: 'More like this', shape: 'poster', cards };
    } catch {
      // The genres do without it.
    }
    return { id: 'related', title: 'In the same genres', shape: 'poster', cards: related(this.#library.titles(), card, 6) };
  }

  /** A title to be played. For a show, the episode that is next. */
  async film(id: string, fromStart: boolean): Promise<Film> {
    const similar = async (about: string) => (await this.#ask<{ id: string }[]>('GET', `similar?${new URLSearchParams({ id: about, limit: '40' })}`)).map((f) => f.id);
    let playing = id;
    if (this.card(id)?.type === 'Series') {
      const { next } = showOf((await this.details(id)).episodes, this.nextOf(id));
      if (!next) throw new Friendly('This show has no episodes yet');
      playing = next.id;
    }
    const film = await openFilm(this.#client, this.#library, playing, { similar, fromStart });
    return {
      ...film,
      record: async (position, moment, plan) => {
        await film.record(position, moment, plan);
        if (moment === 'stop') this.#later();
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
    this.#listeners.clear();
    this.#data.close();
  }
}
