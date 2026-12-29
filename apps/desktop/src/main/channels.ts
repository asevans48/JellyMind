import { randomUUID } from 'node:crypto';
import {
  channelTitles, closest, finishedAt, fitting, FLOORS, hashOf, historyOf, hitsByWord, likeness, LINEUP, lineupOf, START, startedAt, tasteOf, titleOf,
  type Card, type Channel, type ChannelDraft, type ChannelRules, type Hit, type Library, type Lineup, type Place,
} from '@jellymind/app-logic';
import type { ChannelCard, ChannelPage, ChannelSearch, OnChannel } from '../api.ts';
import type { LibraryService } from './library.ts';
import { JsonFile } from './store-file.ts';

/** JSON has no Infinity and would make it null, which stands for "not known". */
const LONGEST = -1;
const swap = (rules: ChannelRules, from: number, to: number): ChannelRules =>
  rules.runtimes ? { ...rules, runtimes: rules.runtimes.map((r) => (r === from ? to : r)) } : rules;
const swapped = (c: Channel, from: number, to: number): Channel => (c.rules ? { ...c, rules: swap(c.rules, from, to) } : c);

interface Kept {
  channels: Channel[];
  /** By the channel's id, the one changed last at the end. */
  places: Record<string, Place>;
}
/** Automatic channels come and go. Of those no longer there, this many are remembered. */
const PLACES = 30;

/** The viewer's channels, and how far each has been watched. Jellyfin has no place for them, so they stay on this device. */
export class ChannelStore {
  readonly #file: JsonFile<Kept | Channel[]>;
  #kept: Kept;
  constructor(path?: string) {
    this.#file = new JsonFile(path);
    const read = this.#file.read() ?? [];
    // The first version kept only the channels, without `alike`: those play just the titles that were chosen.
    const { channels, places } = Array.isArray(read) ? { channels: read, places: {} } : read;
    const own = new Set(channels.map((c) => c.id));
    const rest = Object.keys(places).filter((id) => !own.has(id)).slice(-PLACES);
    this.#kept = {
      channels: channels.map((c) => swapped(c, LONGEST, Infinity)),
      places: Object.fromEntries(Object.entries(places).filter(([id]) => own.has(id) || rest.includes(id))),
    };
  }
  all(): readonly Channel[] {
    return this.#kept.channels;
  }
  /** One that was deleted comes back under the id it had, and where it was. */
  put(draft: ChannelDraft): string {
    const channel: Channel = { ...draft, id: draft.id ?? randomUUID().replaceAll('-', '') };
    const { channels } = this.#kept;
    const there = channels.some((c) => c.id === channel.id);
    this.#save({ channels: there ? channels.map((c) => (c.id === channel.id ? channel : c)) : [...channels, channel] });
    return channel.id;
  }
  delete(id: string): void {
    this.#save({ channels: this.#kept.channels.filter((c) => c.id !== id) });
  }
  place(id: string): Place {
    return this.#kept.places[id] ?? START;
  }
  setPlace(id: string, place: Place): void {
    const { [id]: _, ...places } = this.#kept.places;
    this.#save({ places: { ...places, [id]: place } });
  }
  /** The channel watched last. */
  get current(): string | undefined {
    return Object.entries(this.#kept.places).filter(([, p]) => p.at).toSorted(([, a], [, b]) => (b.at ?? '').localeCompare(a.at ?? ''))[0]?.[0];
  }
  #save(change: Partial<Kept>): void {
    this.#kept = { ...this.#kept, ...change };
    this.#file.write({ ...this.#kept, channels: this.#kept.channels.map((c) => swapped(c, Infinity, LONGEST)) });
  }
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
/** Titles for what was typed, and the genres it names. Undefined without an index. */
export type Meaning = (text: string) => Promise<{ hits: Hit[]; genres: string[] } | undefined>;
/** Titles that stand out as like one, best first, down to a score of `atLeast`. Undefined without an index that knows it. */
export type Near = (id: string, atLeast: number) => Promise<Hit[] | undefined>;
/** The titles on a channel. */
type Members = (c: ChannelDraft) => Promise<Card[]>;

/** Channels the viewer made, and those made from what the viewer is watching. Only reads from the server. */
export class ChannelService {
  readonly #library: LibraryService;
  readonly #store: ChannelStore;
  readonly #near: Near;
  readonly #meaning: Meaning;
  /** What the last list showed, for a search to choose from while the viewer types. */
  #listed: { found: Found; on: Card[] }[] | undefined;
  /** What is being noted about watching, which a lineup waits for. */
  #noting: Promise<void> = Promise.resolve();
  constructor(library: LibraryService, store: ChannelStore, near: Near, meaning: Meaning = async () => undefined) {
    this.#library = library;
    this.#store = store;
    this.#near = near;
    this.#meaning = meaning;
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
  /** Names of titles that may suit a request, best first, for a language model to choose from. */
  async namesFor(text: string): Promise<string[]> {
    const byId = new Map(this.#library.titles().filter((c) => !c.hidden).map((c) => [c.id, c.title]));
    const asked = await this.#meaning(text).catch(() => undefined);
    return (asked?.hits.length ? asked.hits : hitsByWord(this.#library.titles(), text)).flatMap((h) => byId.get(h.id) ?? []).slice(0, OFFERED);
  }
  save(draft: ChannelDraft): string {
    this.#listed = undefined;
    return this.#store.put(draft);
  }
  remove(id: string): void {
    this.#listed = undefined;
    this.#store.delete(id);
  }
  /** An entry began to play. The channel is there now, and what stood before it is passed over. */
  started({ id, round }: OnChannel, itemId: string): Promise<void> {
    return this.#note(async () => {
      const titles = this.#library.titles();
      const found = await this.#find(id, titles);
      const card = this.#library.card(await this.#library.item(itemId));
      if (found) this.#store.setPlace(id, startedAt(open(found.channel, await this.#members(titles)(found.channel)), found.channel.seed, this.#store.place(id), { ...card, round }, new Date().toISOString()));
    });
  }
  finished(id: string, itemId: string): Promise<void> {
    return this.#note(async () => {
      this.#store.setPlace(id, finishedAt(this.#store.place(id), titleOf(this.#library.card(await this.#library.item(itemId))), new Date().toISOString()));
    });
  }
  /** One after the other. That it failed is no reason to stop a film. */
  #note(what: () => Promise<void>): Promise<void> {
    return (this.#noting = this.#noting.then(what).catch((e: unknown) => console.error('A channel lost its place:', (e as Error).name)));
  }

  async #find(id: string, titles: readonly Card[]): Promise<Found | undefined> {
    if (id === NOW) return this.#now(await this.#library.view());
    if (id.startsWith(LIKE)) return this.#like(id.slice(LIKE.length), titles);
    const channel = this.#store.all().find((c) => c.id === id);
    return channel && { channel };
  }
  #card({ channel, reason }: Found, on: readonly Card[]): ChannelCard {
    return {
      channel, count: on.length, art: on.flatMap((c) => c.poster ?? c.wide ?? []).slice(0, 4),
      ...(reason ? { automatic: true, reason } : {}), ...(channel.id === this.#store.current ? { current: true } : {}),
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
    if (!fresh && news && this.#store.place(id) === place) this.#store.setPlace(id, { ...place, episodes: { ...place.episodes, ...line.episodes } });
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
