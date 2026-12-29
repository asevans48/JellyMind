import { JsonFile } from './store-file.ts';

export interface LaterEntry {
  id: string;
  /** Already watched when it was added, so its mark says nothing. Holds what was finished since. */
  again?: string[];
}

/** The Watch later queue, in order, in a file on this device. Jellyfin has no place for one. */
export class WatchLater {
  readonly #file: JsonFile<LaterEntry[]>;
  #entries: LaterEntry[];
  constructor(path?: string) {
    this.#file = new JsonFile(path);
    this.#entries = this.#file.read() ?? [];
  }
  all(): readonly LaterEntry[] {
    return this.#entries;
  }
  has(id: string): boolean {
    return this.#entries.some((e) => e.id === id);
  }
  /** At the end, unless told where. One already there is moved. */
  put(entry: LaterEntry, place = Infinity): void {
    this.#save(this.#entries.filter((e) => e.id !== entry.id).toSpliced(place, 0, entry));
  }
  remove(ids: readonly string[]): void {
    if (ids.some((id) => this.has(id))) this.#save(this.#entries.filter((e) => !ids.includes(e.id)));
  }
  change(entry: LaterEntry): void {
    this.#save(this.#entries.map((e) => (e.id === entry.id ? entry : e)));
  }
  #save(entries: LaterEntry[]): void {
    this.#entries = entries;
    this.#file.write(entries);
  }
}
