import type { OverlayEntry } from '@jellymind/app-logic';
import { JsonFile } from './store-file.ts';

/** Changes kept on this device while the server is read-only. */
export class Overlay {
  readonly #file: JsonFile<Record<string, OverlayEntry>>;
  #entries: Record<string, OverlayEntry>;

  constructor(file?: string) {
    this.#file = new JsonFile(file);
    // Missing or damaged: start empty. It holds nothing that cannot be redone.
    this.#entries = this.#file.read() ?? {};
  }
  get(id: string): OverlayEntry | undefined {
    return this.#entries[id];
  }
  all(): [string, OverlayEntry][] {
    return Object.entries(this.#entries);
  }
  change(id: string, change: Omit<OverlayEntry, 'at'>): void {
    this.changeAll([[id, change]]);
  }
  /** Written to disk once, however many there are. */
  changeAll(changes: readonly (readonly [string, Omit<OverlayEntry, 'at'>])[]): void {
    const at = new Date().toISOString();
    for (const [id, change] of changes) this.#entries[id] = { ...this.#entries[id], ...change, at };
    this.#save();
  }
  clear(): void {
    this.#entries = {};
    this.#save();
  }
  #save(): void {
    this.#file.write(this.#entries);
  }
}
