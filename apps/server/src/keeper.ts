import { createHash, randomUUID } from 'node:crypto';
import { MOST, type Mine, type MineKind, type MineRow, type SentChannel, type ServerChannel } from '@jellymind/contracts';
import type { ChannelRow, ViewerStore } from '@jellymind/store';
import { Refused } from './refused.ts';
import type { Viewer } from './viewers.ts';

/** How many of each kind a viewer may have, and what they are called when there are too many. */
const LIMITS: Record<MineKind, [most: number, name: string]> = {
  rating: [MOST.titles, 'ratings'], hidden: [MOST.titles, 'titles marked Not interested'], genres: [MOST.titles, 'titles with other genres'], later: [MOST.later, 'titles in Watch later'],
  watched: [MOST.titles, 'watched marks'], saved: [MOST.titles, 'saved titles'], list: [MOST.lists, 'playlists and collections'], made: [MOST.lists, 'playlists'],
  place: [MOST.places, 'channels that were watched'],
};
const full = ([most, name]: readonly [number, string]) => new Refused(409, `There is room for ${most.toLocaleString('en')} ${name}, and no more`);
/** Kinds that say when. The server's clock decides, since those of devices differ. */
const DATED = new Set<MineKind>(['watched', 'saved', 'place']);

type Kept = SentChannel & { id: string };
const GONE = 'That channel is not there any more';

/** What belongs to viewers, and the channels for everyone. The viewer is always the one Jellyfin named, never one a request asks for. */
export class Keeper {
  readonly #store: ViewerStore;
  /** The media server that the viewers belong to. */
  readonly #source: string;
  /** One clock for every process, where there are several. */
  readonly #now: () => Date;
  constructor(store: ViewerStore, source: string, now: () => Date = () => new Date()) {
    this.#now = now;
    this.#store = store;
    this.#source = source;
  }
  #who = (viewer: Viewer) => ({ source: this.#source, viewer: viewer.userId });

  /** Everything of one viewer. Undefined when that is what the caller already has. */
  async all(viewer: Viewer, known: string | undefined): Promise<Mine | undefined> {
    const who = this.#who(viewer);
    const [rows, kept] = await Promise.all([this.#store.rows(who), this.#store.channels(who)]);
    const all = { rows: rows as MineRow[], channels: kept.flatMap((c) => this.#shown(viewer, c) ?? []) };
    const version = createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 20);
    return version === known ? undefined : { version, ...all };
  }
  /** Answers the rows as they are kept. */
  async put(viewer: Viewer, rows: readonly MineRow[]): Promise<MineRow[]> {
    const who = this.#who(viewer);
    for (const kind of new Set(rows.map((r) => r.kind))) {
      const ids = [...new Set(rows.flatMap((r) => (r.kind === kind ? [r.id] : [])))];
      const limit = LIMITS[kind];
      if ((await this.#store.count(who, kind, ids)) + ids.length > limit[0]) throw full(limit);
    }
    const at = this.#now().toISOString();
    const dated = rows.map((r) => (DATED.has(r.kind) ? ({ ...r, value: { ...r.value, at } } as MineRow) : r));
    await this.#store.put(who, dated);
    return dated;
  }
  async remove(viewer: Viewer, kind: MineKind, ids?: readonly string[]): Promise<void> {
    await this.#store.remove(this.#who(viewer), kind, ids);
  }
  /** From a device with files of its own: only what was never here. Answers how much there was no room for. */
  async add(viewer: Viewer, rows: readonly MineRow[], channels: readonly SentChannel[]): Promise<{ left: number }> {
    const who = this.#who(viewer);
    const now = this.#now().toISOString();
    const fits: MineRow[] = [];
    for (const kind of new Set(rows.map((r) => r.kind))) {
      const all = rows.filter((r) => r.kind === kind);
      fits.push(...all.slice(0, Math.max(0, LIMITS[kind][0] - (await this.#store.count(who, kind, all.map((r) => r.id))))));
    }
    if (fits.length) {
      // A clock that is ahead must not put an old mark before new ones.
      await this.#store.add(who, fits.map((r) => ('at' in r.value && r.value.at && r.value.at > now ? ({ ...r, value: { ...r.value, at: now } } as MineRow) : r)));
    }
    const kept = channels.slice(0, Math.max(0, MOST.channels - (await this.#own(viewer, channels.flatMap((c) => c.id ?? [])))));
    for (const c of kept) {
      const id = c.id ?? newId();
      await this.#store.addChannel(this.#source, { id, viewer: viewer.userId, shared: false, deleted: false, value: { ...c, id } });
    }
    return { left: rows.length - fits.length + channels.length - kept.length };
  }

  /** How many channels the viewer made, apart from these. */
  async #own(viewer: Viewer, except: readonly string[]): Promise<number> {
    return (await this.#store.channels(this.#who(viewer))).filter((c) => c.viewer === viewer.userId && !except.includes(c.id)).length;
  }
  #may = (viewer: Viewer, c: ChannelRow) => c.viewer === viewer.userId || (c.shared && viewer.administrator);
  /** A channel for everyone names only titles this viewer may see. One that starts from none of those is not shown at all. */
  #shown(viewer: Viewer, row: ChannelRow): ServerChannel | undefined {
    const channel = row.value as Kept;
    const mayChange = this.#may(viewer, row);
    if (!row.shared) return { channel, shared: false, mayChange };
    const seen = (ids: readonly string[]) => ids.filter((id) => viewer.visible.has(id));
    const items = channel.items && seen(channel.items);
    if (items && !items.length && !mayChange) return undefined;
    return { channel: { ...channel, ...(items ? { items } : {}), ...(channel.without ? { without: seen(channel.without) } : {}) } as Kept, shared: true, mayChange };
  }
  /** The channel as it is, if this viewer may change it. */
  async #changing(viewer: Viewer, id: string): Promise<ChannelRow | undefined> {
    const row = await this.#store.channel(this.#source, id);
    if (!row || this.#may(viewer, row)) return row;
    // That somebody has a channel of their own is nobody else's business.
    throw row.shared && !row.deleted ? new Refused(403, 'Only whoever made this channel, or an administrator, can change it') : new Refused(404, GONE);
  }
  async save(viewer: Viewer, channel: SentChannel, shared: boolean | undefined): Promise<ServerChannel | undefined> {
    const was = channel.id === undefined ? undefined : await this.#changing(viewer, channel.id);
    const id = channel.id ?? newId();
    // An older app does not know of it, and would take it away by renaming the channel.
    const { notGenres } = (was?.value as Kept | undefined) ?? {};
    const sent: SentChannel = notGenres && !channel.notGenres ? { ...channel, notGenres } : channel;
    if ((!was || (was.deleted && was.viewer === viewer.userId)) && (await this.#own(viewer, [])) >= MOST.channels) throw full([MOST.channels, 'channels']);
    const row = { id, viewer: was?.viewer ?? viewer.userId, shared: shared ?? was?.shared ?? false, deleted: false, value: { ...(was?.shared ? withUnseen(viewer, sent, was.value as Kept) : sent), id } };
    if (!(await this.#store.putChannel(this.#source, row))) throw new Refused(404, GONE);
    return this.#shown(viewer, row);
  }
  async delete(viewer: Viewer, id: string): Promise<void> {
    const was = await this.#changing(viewer, id);
    if (was && !was.deleted) await this.#store.putChannel(this.#source, { ...was, deleted: true });
  }
}

const newId = () => randomUUID().replaceAll('-', '');
/** Whoever changes a channel for everyone was not shown the titles they may not see, so those stay on it. */
function withUnseen(viewer: Viewer, now: SentChannel, was: Kept): SentChannel {
  const unseen = (ids: readonly string[] | undefined) => (ids ?? []).filter((id) => !viewer.visible.has(id));
  const without = [...new Set([...(now.without ?? []), ...unseen(was.without)])];
  return { ...now, ...(now.items ? { items: [...new Set([...now.items, ...unseen(was.items)])] } : {}), ...(without.length ? { without } : {}) } as SentChannel;
}
