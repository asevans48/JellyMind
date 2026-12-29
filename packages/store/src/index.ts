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
  /** Part of a name is enough. */
  people?: string[] | undefined;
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
  /** Only where several processes can use the index at once. */
  readonly places?: Places | undefined;
  close(): Promise<void>;
}
