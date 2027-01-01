import { MineRowSchema, MOST, SentChannelSchema, type Mine, type MineKind, type MineRow, type MineValue, type SentChannel, type ServerChannel } from '@jellymind/contracts';
import { START, type Channel, type OverlayEntry, type Place } from '@jellymind/app-logic';
import { LONGEST, PLACES, swapped } from './channel-store.ts';
import type { Ask } from './ask.ts';
import type { KeptFile } from './kept-file.ts';
import type { Channels, Genres, Lists, Marks, Queue, Ratings, ViewerData } from './viewer-data.ts';

/** What the server was last known to have, for when it cannot be reached. */
export interface Copy extends Mine {
  /** The files of this device were taken over by that server. */
  merged: boolean;
}
type Rows = Map<MineKind, Map<string, MineRow['value']>>;
export interface ServerDataOptions {
  ask: Ask;
  file: KeptFile<Copy>;
  /** The files on this device, which the server takes over once. They are only read. */
  local: ViewerData;
}
/** Sent at once, in characters. The server takes 4 MB. */
const MUCH = 1_500_000;
const TRY_AGAIN_MS = 10_000;

/** Whether two values that came as JSON say the same, also inside a Map. */
function alike(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([k, v]) => b.has(k) && alike(v, b.get(k)));
  if (Array.isArray(a) !== Array.isArray(b) || a instanceof Map || b instanceof Map) return false;
  const [mine, other] = [Object.entries(a), new Map(Object.entries(b))];
  return mine.length === other.size && mine.every(([k, v]) => other.has(k) && alike(v, other.get(k)));
}
const automatic = (id: string) => id === 'now' || id.startsWith('like:');
const received = (c: SentChannel & { id: string }): Channel => swapped(c as Channel, LONGEST, Infinity);

/** What this device kept by itself, as rows. What the server would not take is left out, and stays in the files. */
export function rowsOf(local: ViewerData, now = Date.now()): { rows: MineRow[]; channels: SentChannel[] } {
  const queue = local.later.all();
  const all: MineRow[] = [
    ...local.marks.all().flatMap(([id, e]) => marked(id, e, e.at)),
    ...local.hidden.all().flatMap(([id, e]): MineRow[] => (e.hidden ? [{ kind: 'hidden', id, value: {} }] : [])),
    ...local.ratings.all().map(([id, stars]): MineRow => ({ kind: 'rating', id, value: { stars } })),
    ...local.genres.all().map(([id, value]): MineRow => ({ kind: 'genres', id, value })),
    // Behind what is in the queue there already, in the order it has here.
    ...queue.map(({ id, again }, i): MineRow => ({ kind: 'later', id, value: { rank: now - queue.length + i, ...(again ? { again } : {}) } })),
    ...local.lists.all().map(({ id, kind, title, items }): MineRow => ({ kind: 'list', id, value: { kind, title: title.slice(0, MOST.listName), items } })),
    ...local.lists.onServer.map((id): MineRow => ({ kind: 'made', id, value: {} })),
    ...local.channels.places().map(([id, value]): MineRow => ({ kind: 'place', id, value })),
  ];
  const rows = all.flatMap((r) => MineRowSchema.safeParse(r).data ?? []);
  const channels = local.channels.all().flatMap((c) => SentChannelSchema.safeParse(swapped(c, Infinity, LONGEST)).data ?? []);
  const lost = all.length - rows.length + local.channels.all().length - channels.length;
  if (lost) console.warn(`${lost} things kept on this device are not in a form the JellyMind server takes`);
  return { rows, channels };
}
/** Watching and saving are rows of their own, so that one does not undo the other. */
function marked(id: string, e: Omit<OverlayEntry, 'at'>, at?: string): MineRow[] {
  const { played, position, favourite, seriesId } = e;
  const more = { ...(seriesId ? { seriesId } : {}), ...(at ? { at } : {}) };
  return [
    ...(played !== undefined || position !== undefined ? [{ kind: 'watched', id, value: { ...(played === undefined ? {} : { played }), ...(position === undefined ? {} : { position }), ...more } } as const] : []),
    ...(favourite === undefined ? [] : [{ kind: 'saved', id, value: { on: favourite, ...more } } as const]),
  ];
}
function* inParts<T>(all: readonly T[], most: number): Generator<T[]> {
  let part: T[] = [];
  let size = 0;
  for (const x of all) {
    const more = JSON.stringify(x).length;
    if (part.length && (part.length >= most || size + more > MUCH)) {
      yield part;
      part = [];
      size = 0;
    }
    part.push(x);
    size += more;
  }
  if (part.length) yield part;
}

/**
 * What belongs to the viewer, on a JellyMind server. Reading is from the copy that was fetched last. A write is over
 * once the server has it, and fails when the server cannot be reached: nothing is put off until later.
 */
export class ServerData implements ViewerData {
  readonly kept = 'server';
  readonly #o: ServerDataOptions;
  #rows: Rows = new Map();
  #channels: ServerChannel[] = [];
  #version = '';
  #merged = false;
  /** Fetching and writing take turns, so that an older answer never replaces a newer write. */
  #turn: Promise<unknown> = Promise.resolve();
  /** What a channel showed as next, with the place it was worked out from. */
  readonly #shown = new Map<string, { from: Place; place: Place }>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(options: ServerDataOptions) {
    this.#o = options;
    const copy = options.file.read();
    if (copy) {
      this.#merged = copy.merged;
      this.#fill(copy);
    } else {
      // Never fetched. What this device has is what the server will have at the least.
      const { rows, channels } = rowsOf(options.local);
      this.#fill({ version: '', rows, channels: channels.map((c) => ({ channel: { ...c, id: c.id ?? '' } as ServerChannel['channel'], shared: false, mayChange: true })) });
    }
  }
  #fill({ version, rows, channels }: Mine): void {
    this.#version = version;
    this.#channels = channels;
    this.#rows = new Map();
    for (const r of rows) this.#set(r);
  }
  #set({ kind, id, value }: MineRow): void {
    const of = this.#rows.get(kind) ?? new Map<string, MineRow['value']>();
    of.set(id, value);
    this.#rows.set(kind, of);
  }
  #of<K extends MineKind>(kind: K): Map<string, MineValue<K>> {
    return (this.#rows.get(kind) ?? new Map()) as Map<string, MineValue<K>>;
  }
  #save(): void {
    const rows = [...this.#rows].flatMap(([kind, of]) => [...of].map(([id, value]) => ({ kind, id, value }) as MineRow));
    this.#o.file.write({ version: this.#version, rows, channels: this.#channels, merged: this.#merged });
  }
  /**
   * After a change of its own, this is not what the version stands for any more. Without this, a change that another
   * device takes back again would never be heard of: the server then has exactly that version.
   */
  #changed(): void {
    this.#version = '';
    this.#save();
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(work);
    this.#turn = run.catch(() => {});
    return run;
  }
  /** Fetches what is new. Says what changed, if anything did. */
  refresh(): Promise<'lists' | 'other' | undefined> {
    return this.#next(() => this.#fetch());
  }
  async #fetch(): Promise<'lists' | 'other' | undefined> {
    if (!this.#merged) await this.#merge();
    const now = await this.#o.ask<Mine | undefined>('GET', `mine?${new URLSearchParams({ known: this.#version })}`);
    if (!now) return undefined;
    const before = { rows: this.#rows, channels: this.#channels };
    this.#fill(now);
    this.#save();
    const same = (kind: MineKind) => alike(before.rows.get(kind) ?? new Map(), this.#rows.get(kind) ?? new Map());
    if (!same('list') || !same('made')) return 'lists';
    return alike(before, { rows: this.#rows, channels: this.#channels }) ? undefined : 'other';
  }
  /** Once for each server. Nothing there is changed or removed by it, and the files stay as they are. */
  async #merge(): Promise<void> {
    const { rows, channels } = rowsOf(this.#o.local);
    let left = 0;
    for (const part of inParts(rows, MOST.rows)) left += (await this.#o.ask<{ left: number }>('POST', 'mine/add', { rows: part, channels: [] })).left;
    for (const part of inParts(channels, MOST.channels)) left += (await this.#o.ask<{ left: number }>('POST', 'mine/add', { rows: [], channels: part })).left;
    if (left) console.warn(`The JellyMind server had no room for ${left} things kept on this device`);
    this.#merged = true;
    this.#save();
  }
  /** Looks now and then for what other devices did. Tells when that was anything. */
  watch(changed: (what: 'lists' | 'other') => void, everyMs: number): void {
    const look = async () => {
      const what = await this.refresh().catch(() => 'away' as const);
      if (this.#closed) return;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => void look(), what === 'away' ? Math.min(TRY_AGAIN_MS, everyMs) : everyMs);
      if (what && what !== 'away') changed(what);
    };
    this.look = () => {
      clearTimeout(this.#timer);
      void look();
    };
    this.look();
  }
  /** Looks at once. */
  look: () => void = () => {};
  close(): void {
    this.#closed = true;
    this.look = () => {};
    clearTimeout(this.#timer);
  }

  async #ready(): Promise<void> {
    if (!this.#merged) await this.#fetch();
  }
  #put(rows: readonly MineRow[]): Promise<void> {
    return this.#next(async () => {
      await this.#ready();
      for (const part of inParts(rows, MOST.rows)) {
        for (const r of await this.#o.ask<MineRow[]>('POST', 'mine/put', { rows: part })) this.#set(r);
      }
      this.#changed();
    });
  }
  /** All of a kind, unless told which. */
  #remove(kind: MineKind, ids?: readonly string[]): Promise<void> {
    return this.#next(async () => {
      await this.#ready();
      for (const part of ids ? inParts(ids, MOST.rows) : [undefined]) {
        await this.#o.ask('POST', 'mine/remove', part ? { kind, ids: part } : { kind, all: true });
        if (part) for (const id of part) this.#rows.get(kind)?.delete(id);
        else this.#rows.delete(kind);
      }
      this.#changed();
    });
  }

  readonly marks: Marks = {
    get: (id) => {
      const [watched, saved] = [this.#of('watched').get(id), this.#of('saved').get(id)];
      if (!watched && !saved) return undefined;
      const { played, position } = watched ?? {};
      const seriesId = watched?.seriesId ?? saved?.seriesId;
      return {
        at: watched?.at ?? saved?.at ?? '', ...(played === undefined ? {} : { played }), ...(position === undefined ? {} : { position }),
        ...(saved ? { favourite: saved.on } : {}), ...(seriesId ? { seriesId } : {}),
      };
    },
    all: () => [...new Set([...this.#of('watched').keys(), ...this.#of('saved').keys()])].map((id) => [id, this.marks.get(id) as OverlayEntry]),
    change: (id, change) => this.marks.changeAll([[id, change]]),
    changeAll: (changes) => this.#put(changes.flatMap(([id, change]) => marked(id, {
      ...change, ...(change.played !== undefined || change.position !== undefined ? { ...withoutAt(this.#of('watched').get(id)), ...change } : {}),
    }))),
    clear: async () => {
      await this.#remove('watched');
      await this.#remove('saved');
    },
  };
  readonly hidden: Marks = {
    get: (id) => (this.#of('hidden').has(id) ? { hidden: true, at: '' } : undefined),
    all: () => [...this.#of('hidden').keys()].map((id) => [id, { hidden: true, at: '' }]),
    change: (id, { hidden }) => (hidden ? this.#put([{ kind: 'hidden', id, value: {} }]) : this.#remove('hidden', [id])),
    changeAll: async (changes) => {
      for (const [id, change] of changes) await this.hidden.change(id, change);
    },
    clear: () => this.#remove('hidden'),
  };
  readonly ratings: Ratings = {
    get: (id) => this.#of('rating').get(id)?.stars,
    all: () => [...this.#of('rating')].map(([id, { stars }]) => [id, stars]),
    set: (id, stars) => (stars === undefined ? this.#remove('rating', [id]) : this.#put([{ kind: 'rating', id, value: { stars } }])),
  };
  readonly genres: Genres = {
    get: (id) => this.#of('genres').get(id),
    all: () => [...this.#of('genres')],
    set: (id, value) => (value ? this.#put([{ kind: 'genres', id, value }]) : this.#remove('genres', [id])),
    clear: () => this.#remove('genres'),
  };
  readonly lists: Lists = ((mine: ServerData): Lists => ({
    all: () => [...mine.#of('list')].map(([id, l]) => ({ id, ...l })).toSorted((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id)),
    put: async ({ kind, title, items }, id = crypto.randomUUID().replaceAll('-', '')) => {
      await mine.#put([{ kind: 'list', id, value: { kind, title, items } }]);
      return id;
    },
    delete: (id) => mine.#remove('list', [id]),
    get onServer() {
      return [...mine.#of('made').keys()];
    },
    knows: (id, there) => (there ? mine.#put([{ kind: 'made', id, value: {} }]) : mine.#remove('made', [id])),
  }))(this);

  #queue(): { id: string; rank: number; again?: string[] | undefined }[] {
    return [...this.#of('later')].map(([id, e]) => ({ id, ...e })).toSorted((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  }
  readonly later: Queue = {
    all: () => this.#queue().map(({ id, again }) => ({ id, ...(again ? { again } : {}) })),
    has: (id) => this.#of('later').has(id),
    // Only the title that is moved is written, so what another device does to the rest stays.
    put: ({ id, again }, place = Infinity) => {
      const others = this.#queue().filter((e) => e.id !== id);
      const [before, after] = [others[place - 1] ?? (place > 0 ? others.at(-1) : undefined), others[place]];
      const rank = after ? (before ? (before.rank + after.rank) / 2 : after.rank - 1) : Math.max(Date.now(), (before?.rank ?? 0) + 1);
      return this.#put([{ kind: 'later', id, value: { rank, ...(again ? { again } : {}) } }]);
    },
    change: ({ id, again }) => {
      const kept = this.#of('later').get(id);
      return kept ? this.#put([{ kind: 'later', id, value: { rank: kept.rank, ...(again ? { again } : {}) } }]) : undefined;
    },
    remove: (ids) => {
      const there = ids.filter((id) => this.later.has(id));
      return there.length ? this.#remove('later', there) : undefined;
    },
  };

  /** A server from before channels could leave genres out took this device's own ones without that. */
  #whole(c: Channel): Channel {
    const notGenres = c.notGenres ? undefined : this.#o.local.channels.all().find((own) => own.id === c.id)?.notGenres;
    return notGenres ? { ...c, notGenres } : c;
  }
  readonly channels: Channels = {
    all: () => this.#channels.map((c) => this.#whole(received(c.channel))),
    about: (id) => this.#channels.find((c) => c.channel.id === id) ?? { shared: false, mayChange: true },
    put: (draft, shared) => this.#next(async () => {
      await this.#ready();
      const kept = await this.#o.ask<ServerChannel>('POST', draft.notGenres?.length ? 'channels/save-leaving-out' : 'channels/save', { channel: swapped(draft as Channel, Infinity, LONGEST), ...(shared === undefined ? {} : { shared }) });
      this.#channels = [...this.#channels.filter((c) => c.channel.id !== kept.channel.id), kept];
      this.#changed();
      return kept.channel.id;
    }),
    delete: (id) => this.#next(async () => {
      await this.#ready();
      await this.#o.ask('POST', 'channels/remove', { id });
      this.#channels = this.#channels.filter((c) => c.channel.id !== id);
      this.#changed();
    }),
    place: (id) => {
      const kept = this.#of('place').get(id) ?? START;
      const shown = this.#shown.get(id);
      return shown?.from === kept ? shown.place : kept;
    },
    places: () => [...this.#of('place')],
    setPlace: async (id, place) => {
      await this.#put([{ kind: 'place', id, value: place }]);
      // Automatic channels come and go, and nobody deletes their places.
      const old = [...this.#of('place')].filter(([x]) => automatic(x)).toSorted(([, a], [, b]) => (b.at ?? '').localeCompare(a.at ?? '')).slice(PLACES).map(([x]) => x);
      if (old.length) await this.#remove('place', old);
    },
    // Not sent. Looking at a channel here must not undo what another device has watched on it.
    noteShown: (id, place) => void this.#shown.set(id, { from: this.#of('place').get(id) ?? START, place }),
  };
}
const withoutAt = (value: MineValue<'watched'> | undefined): Omit<MineValue<'watched'>, 'at'> => {
  const { at: _, ...rest } = value ?? {};
  return rest;
};
