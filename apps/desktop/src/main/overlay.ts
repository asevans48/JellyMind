import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { OverlayEntry } from '@jellymind/app-logic';

/** Changes kept on this device while the server is read-only. */
export class Overlay {
  readonly #file: string | undefined;
  #entries: Record<string, OverlayEntry> = {};

  constructor(file?: string) {
    this.#file = file;
    try {
      if (file) this.#entries = JSON.parse(readFileSync(file, 'utf8')) as Record<string, OverlayEntry>;
    } catch {
      // Missing or damaged: start empty. It holds nothing that cannot be redone.
    }
  }
  get(id: string): OverlayEntry | undefined {
    return this.#entries[id];
  }
  all(): [string, OverlayEntry][] {
    return Object.entries(this.#entries);
  }
  change(id: string, change: Omit<OverlayEntry, 'at'>): void {
    this.#entries[id] = { ...this.#entries[id], ...change, at: new Date().toISOString() };
    this.#save();
  }
  clear(): void {
    this.#entries = {};
    this.#save();
  }
  #save(): void {
    if (!this.#file) return;
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileSync(`${this.#file}.new`, JSON.stringify(this.#entries), { mode: 0o600 });
    renameSync(`${this.#file}.new`, this.#file);
  }
}
