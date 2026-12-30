import type { Channel, ChannelDraft, OverlayEntry, Place } from '@jellymind/app-logic';
import { ChannelStore } from './channel-store.ts';
import { LocalLists, type LocalList } from './local-lists.ts';
import { Overlay } from './overlay.ts';
import { inMemory, type KeptFile } from './kept-file.ts';
import { WatchLater, type LaterEntry } from './watch-later.ts';

/** Kept once this is over. It fails when it could not be, and then nothing has changed. */
export type Done<T = void> = T | Promise<T>;
type Change = Omit<OverlayEntry, 'at'>;

export interface Marks {
  get(id: string): OverlayEntry | undefined;
  all(): [string, OverlayEntry][];
  change(id: string, change: Change): Done;
  changeAll(changes: readonly (readonly [string, Change])[]): Done;
  clear(): Done;
}
export interface Ratings {
  /** Stars, 1 to 5. */
  get(id: string): number | undefined;
  all(): [string, number][];
  /** Without stars the rating is taken away. */
  set(id: string, stars: number | undefined): Done;
}
export interface Lists {
  all(): readonly LocalList[];
  /** Answers its id. */
  put(list: Omit<LocalList, 'id'>, id?: string): Done<string>;
  delete(id: string): Done;
  /** Playlists JellyMind made on Jellyfin. */
  readonly onServer: readonly string[];
  knows(id: string, there: boolean): Done;
}
export interface Queue {
  all(): readonly LaterEntry[];
  has(id: string): boolean;
  /** At the end, unless told where. One already there is moved. */
  put(entry: LaterEntry, place?: number): Done;
  /** Where it is. */
  change(entry: LaterEntry): Done;
  remove(ids: readonly string[]): Done;
}
export interface Channels {
  /** Those the viewer made, and those for everyone. */
  all(): readonly Channel[];
  about(id: string): { shared: boolean; mayChange: boolean };
  /** One that was deleted comes back under the id it had. Without `shared` that stays as it is. */
  put(draft: ChannelDraft, shared?: boolean): Done<string>;
  delete(id: string): Done;
  place(id: string): Place;
  places(): [string, Place][];
  setPlace(id: string, place: Place): Done;
  /** Which episodes were shown as next, without anything being watched. */
  noteShown(id: string, place: Place): void;
}

/**
 * What belongs to the viewer and has no place on Jellyfin, or may not go there. Reading is from memory. It is either
 * in files on this device, or on a JellyMind server; nothing else in the app needs to know which.
 */
export interface ViewerData {
  readonly kept: 'device' | 'server';
  /** Watched, started and saved while Jellyfin is read-only. */
  readonly marks: Marks;
  /** Not interested. */
  readonly hidden: Marks;
  readonly ratings: Ratings;
  readonly lists: Lists;
  readonly later: Queue;
  readonly channels: Channels;
}

class RatingFile implements Ratings {
  readonly #file: KeptFile<Record<string, number>>;
  #stars: Record<string, number>;
  constructor(file: KeptFile<Record<string, number>>) {
    this.#file = file;
    this.#stars = this.#file.read() ?? {};
  }
  get(id: string): number | undefined {
    return this.#stars[id];
  }
  all(): [string, number][] {
    return Object.entries(this.#stars);
  }
  set(id: string, stars: number | undefined): void {
    const { [id]: _, ...rest } = this.#stars;
    this.#stars = stars === undefined ? rest : { ...rest, [id]: stars };
    this.#file.write(this.#stars);
  }
}

/** On this device, with a place for each. Without `file` it lasts as long as the app. */
export const onDevice = (file: <T>(name: string) => KeptFile<T> = () => inMemory()): ViewerData => ({
  kept: 'device', marks: new Overlay(file('changes')), hidden: new Overlay(file('not-interested')), ratings: new RatingFile(file('ratings')),
  lists: new LocalLists(file('lists')), later: new WatchLater(file('watch-later')), channels: new ChannelStore(file('channels')),
});

/** The channel watched last. */
export const watchedLast = (channels: Channels): string | undefined =>
  channels.places().filter(([, p]) => p.at).toSorted(([, a], [, b]) => (b.at ?? '').localeCompare(a.at ?? ''))[0]?.[0];

/** Something was watched to its end, so it leaves the queue. True when that matters to the queue. */
export async function finishedIn(queue: Queue, id: string, seriesId?: string | null): Promise<boolean> {
  const show = queue.all().find((e) => e.id === seriesId);
  const here = queue.has(id);
  if (show?.again && !show.again.includes(id)) await queue.change({ ...show, again: [...show.again, id] });
  if (here) await queue.remove([id]);
  return here || !!show;
}
