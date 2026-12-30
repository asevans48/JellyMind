import type { ListKind } from '@jellymind/agents/types';
import { inMemory, type KeptFile } from './kept-file.ts';

export interface LocalList { id: string; kind: ListKind; title: string; items: string[] }
export interface KeptLists {
  lists: LocalList[];
  /** Playlists JellyMind made on the server. A sign-in cannot list them, but can read one it knows. */
  onServer: string[];
}

/** Playlists and collections, kept on this device. */
export class LocalLists {
  readonly #file: KeptFile<KeptLists>;
  readonly #kept: KeptLists;
  constructor(file: KeptFile<KeptLists> = inMemory()) {
    this.#file = file;
    this.#kept = { lists: [], onServer: [], ...this.#file.read() };
  }
  all(): readonly LocalList[] {
    return this.#kept.lists;
  }
  /** Shaped like the server's ids. */
  put(list: Omit<LocalList, 'id'>, id = crypto.randomUUID().replaceAll('-', '')): string {
    const at = this.#kept.lists.findIndex((l) => l.id === id);
    if (at < 0) this.#kept.lists.push({ ...list, id });
    else this.#kept.lists[at] = { ...list, id };
    this.#file.write(this.#kept);
    return id;
  }
  delete(id: string): void {
    this.#kept.lists = this.#kept.lists.filter((l) => l.id !== id);
    this.#file.write(this.#kept);
  }
  get onServer(): readonly string[] {
    return this.#kept.onServer;
  }
  knows(id: string, there: boolean): void {
    this.#kept.onServer = [...this.#kept.onServer.filter((x) => x !== id), ...(there ? [id] : [])];
    this.#file.write(this.#kept);
  }
}
