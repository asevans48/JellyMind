import { START, type Channel, type ChannelDraft, type ChannelRules, type Place } from '@jellymind/app-logic';
import { inMemory, type KeptFile } from './kept-file.ts';

/** JSON has no Infinity and would make it null, which stands for "not known". */
export const LONGEST = -1;
const swap = (rules: ChannelRules, from: number, to: number): ChannelRules =>
  rules.runtimes ? { ...rules, runtimes: rules.runtimes.map((r) => (r === from ? to : r)) } : rules;
export const swapped = (c: Channel, from: number, to: number): Channel => (c.rules ? { ...c, rules: swap(c.rules, from, to) } : c);

export interface KeptChannels {
  channels: Channel[];
  /** By the channel's id, the one changed last at the end. */
  places: Record<string, Place>;
}
/** Automatic channels come and go. Of those no longer there, this many are remembered. */
export const PLACES = 30;

/** The viewer's channels, and how far each has been watched, kept on this device. Jellyfin has no place for them. */
export class ChannelStore {
  readonly #file: KeptFile<KeptChannels | Channel[]>;
  #kept: KeptChannels;
  constructor(file: KeptFile<KeptChannels | Channel[]> = inMemory()) {
    this.#file = file;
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
    const channel: Channel = { ...draft, id: draft.id ?? crypto.randomUUID().replaceAll('-', '') };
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
  places(): [string, Place][] {
    return Object.entries(this.#kept.places);
  }
  noteShown(id: string, place: Place): void {
    this.setPlace(id, place);
  }
  /** Nobody else uses what is kept on this device. */
  about(): { shared: boolean; mayChange: boolean } {
    return { shared: false, mayChange: true };
  }
  #save(change: Partial<KeptChannels>): void {
    this.#kept = { ...this.#kept, ...change };
    this.#file.write({ ...this.#kept, channels: this.#kept.channels.map((c) => swapped(c, Infinity, LONGEST)) });
  }
}
