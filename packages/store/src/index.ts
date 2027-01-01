export type ItemType = 'Movie' | 'Series' | 'Episode';

/** What is indexed about a title. Nothing about any viewer: no watched state, favourites or playlists. */
export interface IndexItem {
  id: string;
  type: ItemType;
  title: string;
  originalTitle?: string | undefined;
  year?: number | undefined;
  /** Cleaned names, one spelling each. */
  genres: string[];
  /** Those of `genres` that the server does not list: named by a tag, or matched by the language model. */
  matched?: string[] | undefined;
  tags: string[];
  people: string[];
  studios: string[];
  overview: string;
  tagline?: string | undefined;
  /** Seconds. */
  runtime?: number | undefined;
  rating?: number | undefined;
  /** ISO date. */
  added?: string | undefined;
  seriesId?: string | undefined;
  seriesTitle?: string | undefined;
  season?: number | undefined;
  episode?: number | undefined;
  /** Ids of the server's collections this title is in. */
  collections: string[];
}

/** Everything given must hold. Names are compared without regard to case. */
export interface Filter {
  types?: ItemType[] | undefined;
  genres?: string[] | undefined;
  /** Has none of these. */
  notGenres?: string[] | undefined;
  /** Part of a name is enough. */
  people?: string[] | undefined;
  /** Nobody of these, by their whole name. */
  notPeople?: string[] | undefined;
  yearFrom?: number | undefined;
  yearTo?: number | undefined;
  /** Seconds. */
  maxRuntime?: number | undefined;
  minRating?: number | undefined;
}

export interface Hit {
  id: string;
  /** Higher is better. Only comparable within one answer. */
  score: number;
}
export interface StoredItem {
  item: IndexItem;
  /** Changes when anything about the item does. */
  hash: string;
  /** What is turned into a vector. Its vectors are dropped when this changes. */
  text: string;
}

/** Places at a model that several processes share. One that dies gives its places back when they run out. */
export interface Places {
  /**
   * A place for `ticket`, when fewer than `most` are taken and nobody who asked earlier is owed it. Answers how many are
   * taken with this one, or undefined. Asking again soon with the same ticket keeps its turn; viewers go before background work.
   */
  take(resource: string, ticket: string, most: number, background: boolean): Promise<number | undefined>;
  /** Still in use. */
  keep(resource: string, ticket: string): Promise<void>;
  /** Gives back a place, or a turn. */
  leave(ticket: string): Promise<void>;
}

/** The parts of the index. Each has a number that goes up with every change to it. */
export type Part = 'items' | 'vectors' | 'themes' | 'genres';
/** How things stand, read in one question to the database. */
export interface Look {
  versions: Readonly<Record<Part, number>>;
  /** Who does the background work, or did it last. Missing before anybody ever did. */
  worker?: { name: string; /** Its time is not over yet. */ holds: boolean; /** It is this process. */ mine: boolean; /** ISO date. */ since: string } | undefined;
  /** The clock of the database, in milliseconds. Those of the processes may differ. */
  now: number;
}
/** What several processes that use one index tell each other through it. */
export interface Shared {
  look(): Promise<Look>;
  /** Titles by id, with the mark that changes when they do. */
  items(ids: readonly string[]): Promise<{ item: IndexItem; hash: string }[]>;
  /** Vectors written after the version that `look` told. */
  vectorsSince(fingerprint: string, types: readonly ItemType[], version: number): Promise<Map<string, number[]>>;
  readonly lock: WorkerLock;
}
/**
 * Whoever has it, and nobody else, fills the index. It runs out unless it is renewed, so one that dies gives it up. A
 * process that lost it without noticing cannot write any more: the index refuses that with a `LockLost`.
 */
export interface WorkerLock {
  /** It lasts this long after it was taken or renewed. */
  readonly forMs: number;
  /** From here on this process writes to the index only while it has the lock. */
  required(): void;
  /** Answers false while somebody else has it. */
  take(name: string): Promise<boolean>;
  /** Answers false when it is gone. */
  renew(): Promise<boolean>;
  leave(): Promise<void>;
}
export class LockLost extends Error {
  constructor() {
    super('Another process does the background work now');
  }
}

/** Somebody with an account on a media server. Both ids are only ever compared. */
export interface Who { source: string; viewer: string }
/** One thing kept for a viewer. What `value` holds is up to whoever writes it. */
export interface ViewerRow { kind: string; id: string; value: unknown }
export interface ChannelRow {
  id: string;
  /** Who made it. */
  viewer: string;
  /** For everyone on that media server. */
  shared: boolean;
  deleted: boolean;
  value: unknown;
}
/**
 * What belongs to viewers. Unlike the index it cannot be made again. The last write of a row wins, and a
 * deleted row leaves a mark, so that `add` does not bring it back. A write waits only for others of the same viewer
 * or channel.
 */
export interface ViewerStore {
  /** By kind and id. */
  rows(who: Who): Promise<ViewerRow[]>;
  /** How many there are of a kind, apart from these. */
  count(who: Who, kind: string, except: readonly string[]): Promise<number>;
  put(who: Who, rows: readonly ViewerRow[]): Promise<void>;
  /** Only those that never were there. */
  add(who: Who, rows: readonly ViewerRow[]): Promise<void>;
  /** All of that kind, unless told which. */
  remove(who: Who, kind: string, ids?: readonly string[]): Promise<void>;

  /** The viewer's own and those for everyone, by id. Without deleted ones. */
  channels(who: Who): Promise<ChannelRow[]>;
  /** Also a deleted one. */
  channel(source: string, id: string): Promise<ChannelRow | undefined>;
  /** Answers false, and changes nothing, when that channel was made by another viewer than the row says. */
  putChannel(source: string, row: ChannelRow): Promise<boolean>;
  /** Only when it never was there. */
  addChannel(source: string, row: ChannelRow): Promise<void>;
}

/** Where the index lives. Every implementation must pass the suite in conformance.ts. */
export interface SearchStore {
  hashes(): Promise<Map<string, string>>;
  upsert(records: readonly StoredItem[]): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  /** Makes what was written findable by full text. Call once after each batch of changes. */
  finish(): Promise<void>;
  all(): Promise<IndexItem[]>;

  /** Items with no vector from this embedder: movies and series first, then episodes. */
  missing(fingerprint: string, limit: number): Promise<{ id: string; text: string }[]>;
  /** A vector whose text has changed since it was asked for is ignored. */
  putVectors(fingerprint: string, vectors: readonly { id: string; text: string; vector: readonly number[] }[]): Promise<void>;
  coverage(fingerprint: string): Promise<{ done: number; total: number }>;
  vectors(fingerprint: string, types: readonly ItemType[]): Promise<Map<string, number[]>>;
  /** Drops the vectors of every embedder not listed. */
  keepOnly(fingerprints: readonly string[]): Promise<void>;

  lexical(text: string, filter: Filter, limit: number): Promise<Hit[]>;
  nearest(fingerprint: string, vector: readonly number[], filter: Filter, limit: number): Promise<Hit[]>;

  /** Small values Core keeps, such as named themes. */
  getState(key: string): Promise<string | undefined>;
  setState(key: string, value: string): Promise<void>;
  readonly viewers: ViewerStore;
  /** Only where several processes can use the index at once. */
  readonly places?: Places | undefined;
  readonly shared?: Shared | undefined;
  /** Only where the store is a file: a copy of everything as it is at one moment, made while the store is in use. */
  copyTo?(path: string): Promise<void>;
  /** Bytes on disk. Only where the store is a file. */
  size?(): number;
  close(): Promise<void>;
}
