import { randomUUID } from 'node:crypto';
import type { ListKind } from '@jellymind/agents/types';
import { JsonFile } from './store-file.ts';

export interface LocalList { id: string; kind: ListKind; title: string; items: string[] }
interface Kept {
  lists: LocalList[];
  /** Playlists JellyMind made on the server. A sign-in cannot list them, but can read one it knows. */
  onServer: string[];
}

/** Playlists and collections, in a file on this device. */
export class LocalLists {
  readonly #file: JsonFile<Kept>;
  readonly #kept: Kept;
  constructor(path?: string) {
    this.#file = new JsonFile(path);
    this.#kept = { lists: [], onServer: [], ...this.#file.read() };
  }
  all(): readonly LocalList[] {
    return this.#kept.lists;
  }
  /** Shaped like the server's ids. */
  put(list: Omit<LocalList, 'id'>, id = randomUUID().replaceAll('-', '')): string {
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
