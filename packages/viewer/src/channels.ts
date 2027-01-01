import {
  channelTitles, closest, finishedAt, fitting, FLOORS, hashOf, historyOf, hitsByWord, likeness, LINEUP, lineupOf, moodOf, startedAt, tasteOf, titleOf,
  type Card, type Channel, type ChannelDraft, type Entry, type Hit, type Library, type Lineup,
} from '@jellymind/app-logic';
import type { LibraryService } from './library.ts';
import { watchedLast, type Channels } from './viewer-data.ts';

export interface ChannelCard {
  channel: Channel;
  /** Movies and shows on it. */
  count: number;
  art: string[];
  /** Made from what the viewer is watching, and not kept. */
  automatic?: boolean;
  reason?: string;
  /** The one watched last. */
  current?: boolean;
  /** For everyone on the JellyMind server. */
  shared?: boolean;
  /** Made by another viewer, who alone may change it, or an administrator. */
  locked?: boolean;
}
/** Where an entry stands: which channel, and which time round. */
export interface OnChannel { id: string; round: number }
export interface ChannelPage extends ChannelCard {
  /** What plays, one after another, from where the viewer is on it. */
  lineup: Entry[];
  /** Every movie and show on it. */
  titles: { id: string; title: string }[];
}
export interface ChannelSearch {
  /** Channels that fit, best first, with the titles on them that fit best, and the genres of their rules that were asked for. */
  fits: { id: string; titles: string[]; genres: string[] }[];
  /** The best titles of the library for the same words, to make a channel from. */
  seeds: string[];
}

const NOW = 'now';
const LIKE = 'like:';
/** A title with fewer others than this is not worth a channel that nobody asked for. */
const FEW = 2;
/** Shows whose episodes are asked for at the same time. */
const AT_ONCE = 8;
/** Titles that a channel made from a search starts from. */
const SEEDS = 4;
/** Titles a language model is shown. */
const OFFERED = 60;

const open = ({ unwatched }: Channel, on: readonly Card[]) => on.filter((c) => !unwatched || !c.played);

type Found = { channel: Channel; reason?: string };
/** Titles for what was typed, and the genres it names. `spared` when moods it does not want were left out. Undefined without an index. */
export type Meaning = (text: string) => Promise<{ hits: Hit[]; genres: string[]; spared?: boolean } | undefined>;
/** Titles that stand out as like one, best first, down to a score of `atLeast`. Undefined without an index that knows it. */
export type Near = (id: string, atLeast: number) => Promise<Hit[] | undefined>;
/** The titles on a channel. */
type Members = (c: ChannelDraft) => Promise<Card[]>;

/** Channels the viewer made, and those made from what the viewer is watching. Only reads from the server. */
export class ChannelService {
  readonly #library: LibraryService;
  #store: Channels;
  readonly #near: Near;
  readonly #meaning: Meaning;
  /** What the last list showed, for a search to choose from while the viewer types. */
  #listed: { found: Found; on: Card[] }[] | undefined;
  /** What is being noted about watching, which a lineup waits for. */
  #noting: Promise<void> = Promise.resolve();
  constructor(library: LibraryService, store: Channels, near: Near, meaning: Meaning = async () => undefined) {
    this.#library = library;
    this.#store = store;
    this.#near = near;
    this.#meaning = meaning;
  }

  /** Moves to channels that are kept somewhere else. */
  use(store: Channels): void {
    this.#store = store;
    this.#listed = undefined;
  }
  /** Automatic ones first, then the viewer's by name. */
  async list(): Promise<ChannelCard[]> {
    await this.#noting;
    const view = await this.#library.view();
    const members = this.#members(view.titles);
    // A show in progress has its date on the episode, and without one it would never be a seed.
    const dated = new Map(historyOf(view, {}, Date.now()).map((c) => [c.id, c]));
    const now = this.#now(view);
    const found: Found[] = now ? [now] : [];
    const { seeds } = tasteOf({ ...view, titles: view.titles.map((c) => dated.get(c.id) ?? c) }, Date.now());
    for (const like of seeds.flatMap((id) => this.#like(id, view.titles) ?? [])) {
      if (found.length < (now ? 4 : 3) && (await members(like.channel)).length > FEW) found.push(like);
    }
    const own = this.#store.all().toSorted((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    this.#listed = await Promise.all([...found, ...own.map((channel): Found => ({ channel }))].map(async (f) => ({ found: f, on: await members(f.channel) })));
    return this.#listed.map((l) => this.#card(l.found, l.on));
  }
  /** Channels for a name or a description, best first, by everything on them. */
  async search(text: string): Promise<ChannelSearch> {
    if (!this.#listed) await this.list();
    const titles = this.#library.titles().filter((c) => !c.hidden);
    const byId = new Map(titles.map((c) => [c.id, c.title]));
    const asked = await this.#meaning(text).catch(() => undefined);
    const hits = (asked?.hits ?? hitsByWord(titles, text)).filter((h) => byId.has(h.id));
    const all = (this.#listed ?? []).map(({ found, on }) => ({ channel: found.channel, on: on.map((c) => c.id) }));
    return {
      fits: fitting(all, text, { hits, genres: asked?.genres, library: titles.length }).map(({ id, titles: some, genres }) => ({ id, genres, titles: some.flatMap((t) => byId.get(t) ?? []) })),
      seeds: closest(hits).slice(0, SEEDS).map((h) => h.id),
    };
  }
  /** One channel with the next entries of its lineup. Undefined when it is not there any more. */
  async page(id: string, entries = LINEUP): Promise<ChannelPage | undefined> {
    await this.#noting;
    const titles = this.#library.titles();
    const found = await this.#find(id, titles);
    if (!found) return undefined;
    const on = await this.#members(titles)(found.channel);
    return { ...this.#card(found, on), titles: on.map(({ id: titleId, title }) => ({ id: titleId, title })), lineup: await this.#lineup(found.channel, on, entries) };
  }
  /** The names of the viewer's own. */
  names(): string[] {
    return this.#store.all().map((c) => c.title);
  }
  /** The viewer's own and those for everyone, without what is on them. */
  kept(): { id: string; title: string; shared: boolean; locked: boolean }[] {
    return this.#store.all().map(({ id, title }) => {
      const { shared, mayChange } = this.#store.about(id);
      return { id, title, shared, locked: !mayChange };
    });
  }
  one(id: string): Channel | undefined {
    return this.#store.all().find((c) => c.id === id);
  }
  /** What would be on a channel that has not been made. */
  preview(draft: ChannelDraft): Promise<Card[]> {
    return this.#members(this.#library.titles())(draft);
  }
  /** Titles to start a channel from, for a description. Only of those in `among`. */
  async seedsFor(text: string, among: readonly Card[]): Promise<Card[]> {
    const byId = new Map(among.filter((c) => !c.hidden).map((c) => [c.id, c]));
    const asked = (await this.#meaning(text).catch(() => undefined))?.hits.filter((h) => byId.has(h.id));
    return closest(asked?.length ? asked : hitsByWord([...byId.values()], text)).slice(0, SEEDS).flatMap((h) => byId.get(h.id) ?? []);
  }
  /** The same without titles that are plainly of these moods or about these things. Undefined when nothing can tell. */
  async seedsSparing(text: string, avoid: readonly string[], among: readonly Card[]): Promise<Card[] | undefined> {
    const byId = new Map(among.filter((c) => !c.hidden).map((c) => [c.id, c]));
    const asked = await this.#meaning(`${text}${avoid.map((a) => (moodOf(a) ? `, not too ${a}` : `, no ${a}`)).join('')}`).catch(() => undefined);
    return asked?.spared ? closest(asked.hits.filter((h) => byId.has(h.id))).slice(0, SEEDS).flatMap((h) => byId.get(h.id) ?? []) : undefined;
  }
  /** Names of titles that may suit a request, best first, for a language model to choose from. */
  async namesFor(text: string): Promise<string[]> {
    const byId = new Map(this.#library.titles().filter((c) => !c.hidden).map((c) => [c.id, c.title]));
    const asked = await this.#meaning(text).catch(() => undefined);
    return (asked?.hits.length ? asked.hits : hitsByWord(this.#library.titles(), text)).flatMap((h) => byId.get(h.id) ?? []).slice(0, OFFERED);
  }
  /** Answers its id. With `shared` it is for everyone, or no longer. */
  async save(draft: ChannelDraft, shared?: boolean): Promise<string> {
    const id = await this.#store.put(draft, shared);
    this.#listed = undefined;
    return id;
  }
  async remove(id: string): Promise<void> {
    await this.#store.delete(id);
    this.#listed = undefined;
  }
  /** An entry began to play. The channel is there now, and what stood before it is passed over. */
  started({ id, round }: OnChannel, itemId: string): Promise<void> {
    return this.#note(async () => {
      const titles = this.#library.titles();
      const found = await this.#find(id, titles);
      const card = this.#library.card(await this.#library.item(itemId));
      if (found) await this.#store.setPlace(id, startedAt(open(found.channel, await this.#members(titles)(found.channel)), found.channel.seed, this.#store.place(id), { ...card, round }, new Date().toISOString()));
    });
  }
  finished(id: string, itemId: string): Promise<void> {
    return this.#note(async () => {
      await this.#store.setPlace(id, finishedAt(this.#store.place(id), titleOf(this.#library.card(await this.#library.item(itemId))), new Date().toISOString()));
    });
  }
  /** One after the other. One that fails does not hold up the next. */
  #note(what: () => Promise<void>): Promise<void> {
    const noted = this.#noting.then(what);
    this.#noting = noted.catch((e: unknown) => console.error('A channel lost its place:', (e as Error).name));
    return noted;
  }

  async #find(id: string, titles: readonly Card[]): Promise<Found | undefined> {
    if (id === NOW) return this.#now(await this.#library.view());
    if (id.startsWith(LIKE)) return this.#like(id.slice(LIKE.length), titles);
    const channel = this.#store.all().find((c) => c.id === id);
    return channel && { channel };
  }
  #card({ channel, reason }: Found, on: readonly Card[]): ChannelCard {
    const { shared, mayChange } = this.#store.about(channel.id);
    return {
      channel, count: on.length, ...(shared ? { shared } : {}), ...(mayChange ? {} : { locked: true }), art: on.flatMap((c) => c.poster ?? c.wide ?? []).slice(0, 4),
      ...(reason ? { automatic: true, reason } : {}), ...(channel.id === watchedLast(this.#store) ? { current: true } : {}),
    };
  }
  /**
   * Asks the index what is like the titles a channel starts from. What it does not know is worked out from the
   * cards. Each title is measured against the library by itself, so one that is unlike the others still brings
   * its own, and they are asked for once, down to the lowest floor of any channel.
   */
  #members(titles: readonly Card[]): Members {
    const known = new Set(titles.map((c) => c.id));
    type Alike = { by: 'meaning' | 'words'; hits: Hit[] };
    const asked = new Map<string, Promise<Alike>>();
    let onPaper: ReturnType<typeof likeness> | undefined;
    const alike = async (id: string): Promise<Alike> => {
      const found = await this.#near(id, FLOORS.wide.meaning).catch(() => undefined);
      if (found) return { by: 'meaning', hits: found.filter((h) => known.has(h.id)) };
      const card = titles.find((c) => c.id === id);
      return { by: 'words', hits: card ? (onPaper ??= likeness(titles))(card, FLOORS.wide.words) : [] };
    };
    return async (c) => {
      const seeds = c.alike ? (c.items ?? []) : [];
      for (const id of seeds) if (!asked.has(id)) asked.set(id, alike(id));
      const floor = FLOORS[c.reach ?? 'normal'];
      return channelTitles(titles, c, new Map(await Promise.all(seeds.map(async (id) => {
        const { by, hits } = await (asked.get(id) as Promise<Alike>);
        return [id, hits.filter((h) => h.score >= floor[by]).map((h) => h.id)] as const;
      }))));
    };
  }
  async #lineup(channel: Channel, on: readonly Card[], entries: number): Promise<ChannelPage['lineup']> {
    const { id, unwatched } = channel;
    const place = this.#store.place(id);
    // What is next in the shows being watched is all that "Now watching" is about, so it never waits.
    const fresh = unwatched || id === NOW;
    const now = place.now && place.episodes[place.now];
    const from = fresh ? { ...place, episodes: now ? { [place.now as string]: now } : {} } : place;
    const episodes = new Map<string, Card[]>();
    let line: Lineup;
    // Episodes are read only for shows that get a turn.
    while ((line = lineupOf(open(channel, on), episodes, channel, from, entries)).missing.length) {
      for (let i = 0; i < line.missing.length; i += AT_ONCE) {
        await Promise.all(line.missing.slice(i, i + AT_ONCE).map(async (show) => episodes.set(show, await this.#library.episodeCards(show))));
      }
    }
    const news = Object.entries(line.episodes).some(([show, e]) => place.episodes[show] !== e);
    // Watching may have moved the channel meanwhile.
    if (!fresh && news && this.#store.place(id) === place) this.#store.noteShown(id, { ...place, episodes: { ...place.episodes, ...line.episodes } });
    return line.entries;
  }

  #now({ next, titles }: Pick<Library, 'next' | 'titles'>): Found | undefined {
    const shows = new Set(titles.flatMap((c) => (c.hidden ? [] : [c.id])));
    const items = [...new Set(next.flatMap((c) => c.seriesId ?? []))].filter((id) => shows.has(id));
    return items.length ? { channel: { id: NOW, title: 'Now watching', seed: hashOf(NOW), items }, reason: 'The next episodes of the shows you are in the middle of' } : undefined;
  }
  #like(id: string, titles: readonly Card[]): Found | undefined {
    const seed = titles.find((c) => c.id === id);
    return seed && {
      channel: { id: LIKE + id, title: `More like ${seed.title}`, seed: hashOf(id), items: [id], alike: true },
      reason: `Because you ${seed.favourite && !seed.played ? 'saved' : 'watched'} ${seed.title}`,
    };
  }
}
