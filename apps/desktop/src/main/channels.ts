import { randomUUID } from 'node:crypto';
import { channelTitles, drawOf, episodesFrom, hashOf, historyOf, LINEUP, lineupOf, related, tasteOf, type Card, type Channel, type ChannelDraft, type ChannelRules, type Library, type Turn } from '@jellymind/app-logic';
import type { ChannelCard, ChannelPage } from '../api.ts';
import type { LibraryService } from './library.ts';
import { JsonFile } from './store-file.ts';

/** JSON has no Infinity and would make it null, which stands for "not known". */
const LONGEST = -1;
const swap = (rules: ChannelRules, from: number, to: number): ChannelRules =>
  rules.runtimes ? { ...rules, runtimes: rules.runtimes.map((r) => (r === from ? to : r)) } : rules;
const swapped = (c: Channel, from: number, to: number): Channel => (c.rules ? { ...c, rules: swap(c.rules, from, to) } : c);

/** The viewer's channels. Jellyfin has no place for them, so they stay on this device. */
export class ChannelStore {
  readonly #file: JsonFile<Channel[]>;
  #channels: Channel[];
  constructor(path?: string) {
    this.#file = new JsonFile(path);
    this.#channels = (this.#file.read() ?? []).map((c) => swapped(c, LONGEST, Infinity));
  }
  all(): readonly Channel[] {
    return this.#channels;
  }
  /** One that was deleted comes back under the id it had. */
  put(draft: ChannelDraft): string {
    const channel: Channel = { ...draft, id: draft.id ?? randomUUID().replaceAll('-', '') };
    const there = this.#channels.some((c) => c.id === channel.id);
    this.#save(there ? this.#channels.map((c) => (c.id === channel.id ? channel : c)) : [...this.#channels, channel]);
    return channel.id;
  }
  delete(id: string): void {
    this.#save(this.#channels.filter((c) => c.id !== id));
  }
  #save(channels: Channel[]): void {
    this.#channels = channels;
    this.#file.write(channels.map((c) => swapped(c, Infinity, LONGEST)));
  }
}

const NOW = 'now';
const LIKE = 'like:';
/** Fewer similar titles than this are not worth a channel. */
const FEW = 4;
const MANY = 12;
/** Shows whose episodes are asked for at the same time. */
const AT_ONCE = 8;

type Automatic = { channel: Channel; reason: string };

/** Channels the viewer made, and those made from what the viewer is watching. Only reads from the server. */
export class ChannelService {
  readonly #library: LibraryService;
  readonly #store: ChannelStore;
  readonly #similar: (id: string, limit: number) => Promise<string[]>;
  constructor(library: LibraryService, store: ChannelStore, similar: (id: string, limit: number) => Promise<string[]>) {
    this.#library = library;
    this.#store = store;
    this.#similar = similar;
  }

  /** Automatic ones first, then the viewer's by name. */
  async list(): Promise<ChannelCard[]> {
    const view = await this.#library.view();
    // A show in progress has its date on the episode, and without one it would never be a seed.
    const dated = new Map(historyOf(view, {}, Date.now()).map((c) => [c.id, c]));
    const like: Automatic[] = [];
    for (const seed of tasteOf({ ...view, titles: view.titles.map((c) => dated.get(c.id) ?? c) }, Date.now()).seeds) {
      const found = like.length < 3 && (await this.#like(seed, view.titles));
      if (found) like.push(found);
    }
    const now = this.#now(view);
    return [
      ...[...(now ? [now] : []), ...like].map((a) => this.#card(a.channel, view.titles, a.reason)),
      ...this.#store.all().toSorted((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })).map((c) => this.#card(c, view.titles)),
    ];
  }
  /** One channel with its lineup. Undefined when it is not there any more. */
  async page(id: string): Promise<ChannelPage | undefined> {
    const titles = this.#library.titles();
    const automatic = id === NOW ? this.#now(await this.#library.view()) : id.startsWith(LIKE) ? await this.#like(id.slice(LIKE.length), titles) : undefined;
    const channel = automatic?.channel ?? this.#store.all().find((c) => c.id === id);
    return channel && { ...this.#card(channel, titles, automatic?.reason), lineup: await this.#lineup(channel, titles) };
  }
  save(draft: ChannelDraft): string {
    return this.#store.put(draft);
  }
  remove(id: string): void {
    this.#store.delete(id);
  }

  #card(channel: Channel, titles: readonly Card[], reason?: string): ChannelCard {
    const on = channelTitles(titles, channel);
    return { channel, count: on.length, art: on.flatMap((c) => c.poster ?? c.wide ?? []).slice(0, 4), ...(reason ? { automatic: true, reason } : {}) };
  }
  async #lineup(channel: Channel, titles: readonly Card[]): Promise<Card[]> {
    const drawn = drawOf(channelTitles(titles, channel), channel);
    const turns: Turn[] = [];
    // Episodes are read only for as many shows as get a turn.
    for (let i = 0; i < drawn.length && turns.length < LINEUP; i += AT_ONCE) {
      const some = await Promise.all(drawn.slice(i, i + AT_ONCE).map(async (card): Promise<Turn> => ({
        card, episodes: card.type === 'Series' ? (await this.#library.episodes(card.id)).map((e) => this.#library.card(e)) : [],
      })));
      turns.push(...some.filter((t) => t.card.type === 'Movie' || episodesFrom(t.episodes, channel.unwatched).length));
    }
    return lineupOf(turns.slice(0, LINEUP), channel);
  }

  #automatic(id: string, title: string, items: string[], reason: string): Automatic {
    return { channel: { id, title, order: 'shuffle', seed: hashOf(id), items }, reason };
  }
  #now({ next, titles }: Pick<Library, 'next' | 'titles'>): Automatic | undefined {
    const shows = new Set(titles.flatMap((c) => (c.hidden ? [] : [c.id])));
    const items = [...new Set(next.flatMap((c) => c.seriesId ?? []))].filter((id) => shows.has(id));
    return items.length ? this.#automatic(NOW, 'Now watching', items, 'The next episodes of the shows you are in the middle of') : undefined;
  }
  async #like(id: string, titles: readonly Card[]): Promise<Automatic | undefined> {
    const seed = titles.find((c) => c.id === id);
    if (!seed) return undefined;
    const byId = new Map(titles.map((c) => [c.id, c]));
    // The index may still be starting. Shared genres are the next best guide.
    const alike = (await this.#similar(id, MANY).catch((): string[] => [])).flatMap((s) => byId.get(s) ?? []);
    const found = (alike.length ? alike : related(titles, seed, MANY)).filter((c) => c.id !== id && !c.hidden);
    const items = [...new Set(found.map((c) => c.id))].slice(0, MANY);
    return items.length < FEW ? undefined : this.#automatic(LIKE + id, `More like ${seed.title}`, items, `Because you ${seed.favourite && !seed.played ? 'saved' : 'watched'} ${seed.title}`);
  }
}
