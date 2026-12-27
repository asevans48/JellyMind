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
}

export interface ListCard {
  id: string;
  kind: 'collection' | 'playlist';
  title: string;
  /** Made by rules on the server, by the SmartLists plugin. */
  smart: boolean;
  items: string[];
  /** Artwork of the first few titles, for the collage. */
  art: string[];
}

export interface Row {
  id: string;
  title: string;
  reason?: string;
  shape: 'poster' | 'wide';
  cards: Card[];
}

export interface Library {
  titles: Card[];
  finish: Card[];
  next: Card[];
  lists: ListCard[];
  /** False when this sign-in has no safe way to list playlists. */
  playlistsAvailable: boolean;
}
