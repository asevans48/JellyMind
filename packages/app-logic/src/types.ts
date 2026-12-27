/** What the user interface knows about a title. Built by the app from Jellyfin item data. */
export interface Card {
  id: string;
  type: 'Movie' | 'Series' | 'Episode';
  title: string;
  year?: number;
  /** Seconds. */
  duration?: number;
  rating?: number;
  genres: string[];
  overview: string;
  /** ISO dates. */
  added?: string;
  lastPlayed?: string;
  poster?: string;
  wide?: string;
  favourite: boolean;
  played: boolean;
  /** Seconds watched, when the title is part way through. */
  position: number;
  seriesId?: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  unwatched?: number;
  /** Marked Not interested on this device. */
  hidden?: boolean;
}

export interface ListCard {
  id: string;
  kind: 'collection' | 'playlist';
  title: string;
  /** Made by rules on the server, by the SmartLists plugin. */
  smart: boolean;
  /** Kept on this device and not on the server. */
  local?: boolean;
  items: string[];
  /** Artwork of the first few titles, for the collage. */
  art: string[];
}

export interface Row {
  id: string;
  title: string;
  reason?: string;
  /** Put together by JellyMind, so it carries the spark. */
  ai?: boolean;
  shape: 'poster' | 'wide';
  cards: Card[];
}

/** What Core adds to the home page. Ids, best first. */
export interface HomeParts {
  picks: { id: string; because?: string }[];
  because: { seed: string; items: string[] }[];
  themes: ThemeCard[];
  /** How well a title fits this viewer, 0 to 1. */
  fit: Record<string, number>;
}
export interface ThemeCard {
  id: string;
  name: string;
  description?: string | undefined;
  items: string[];
}

export interface Library {
  titles: Card[];
  finish: Card[];
  next: Card[];
  lists: ListCard[];
  /** False when this sign-in has no safe way to list playlists. */
  playlistsAvailable: boolean;
}
