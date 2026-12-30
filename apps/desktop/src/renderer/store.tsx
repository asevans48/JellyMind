import { createContext, useContext } from 'react';
import type { Card, ChannelDraft, HomeParts, Library, ListCard, ThemeCard } from '@jellymind/app-logic';
import type { OnChannel } from '@jellymind/viewer';
import type { Status } from '../api.ts';

export type View =
  | { name: 'home' } | { name: 'movies' } | { name: 'shows' } | { name: 'genres' } | { name: 'mylist'; tab?: 'later' | 'history' } | { name: 'settings' }
  | { name: 'genre'; genres: string[] } | { name: 'row'; id: string } | { name: 'title'; id: string } | { name: 'list'; id: string } | { name: 'theme'; id: string }
  | { name: 'channels' } | { name: 'channel'; id: string } | { name: 'edit-channel'; draft: ChannelDraft; shared?: boolean }
  /** `list` is what the viewer wants to change. */
  | { name: 'console'; list?: string };

export interface PlayRequest {
  id: string;
  fromStart?: boolean;
  /** What follows, when playing a list. */
  queue?: string[];
  /** Playing a channel, with what follows on it. Instead of `queue`. */
  channel?: OnChannel & { next: { id: string; round: number }[] };
}
export interface Store {
  library: Library;
  /** Missing until the library has been learned. */
  parts: HomeParts | undefined;
  status: Extract<Status, { phase: 'ready' }>;
  view: View;
  /** `instead` leaves the page that is shown out of the way back. */
  go(view: View, instead?: boolean): void;
  back(): void;
  open(card: Card): void;
  play(request: PlayRequest): void;
  /** Plays a movie or episode, or the right episode of a series. */
  playCard(card: Card): void;
  /** From its first unwatched title. */
  playList(id: string): void;
  save(card: Card): void;
  hide(card: Card): void;
  /** 1 to 5 stars, or none. */
  rate(card: Card, stars: number | undefined): void;
  /** Adds to the Watch later queue, or takes off. */
  later(card: Card): void;
  /** Plays the Watch later queue, from the title with this id on. */
  playLater(id?: string): void;
  /** To the front of the Watch later queue. */
  first(card: Card): void;
  theme(id: string): ThemeCard | undefined;
  setPlayed(card: Card, on: boolean): Promise<void>;
  clearPosition(card: Card): void;
  toast(text: string, undo?: () => void): void;
  refresh(): Promise<void>;
  list(id: string): ListCard | undefined;
}
export const StoreContext = createContext<Store | undefined>(undefined);
export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('No store');
  return store;
}
/** Where JellyMind keeps what belongs to the viewer, in words. */
export const keptIn = ({ kept }: Pick<Library, 'kept'>) => (kept === 'server' ? 'on your JellyMind server' : 'on this device');
export const sized = (url: string | undefined, w: number) => url && `${url}?w=${w}`;
