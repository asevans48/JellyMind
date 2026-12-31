import type { Core } from '@jellymind/core';
import type { JellyfinClient } from '@jellymind/jellyfin';
import { indexPages, readCollections } from '@jellymind/sync';

const EVERY_MS = 15 * 60_000;
const SOON_MS = 5000;

export interface ReadingOptions {
  client: JellyfinClient;
  core: Core;
  /** What people may see has changed too. */
  changed: () => void;
  log: (line: string) => void;
}
/** Keeps the index like the library: reads all of it now, every quarter of an hour, and soon after Jellyfin tells of a change. */
export class Reading {
  readonly #o: ReadingOptions;
  readonly #stopped = new AbortController();
  readonly #timer: NodeJS.Timeout;
  readonly #unwatch: () => void;
  #soon: NodeJS.Timeout | undefined;
  #reading: Promise<void> | undefined;
  #again = false;
  /** The first time through. */
  readonly first: Promise<void>;

  constructor(options: ReadingOptions) {
    this.#o = options;
    this.first = this.#now();
    this.first.catch(this.#failed);
    this.#timer = setInterval(this.#quietly, EVERY_MS);
    this.#unwatch = options.client.watch({
      onLibraryChanged: () => {
        clearTimeout(this.#soon);
        this.#soon = setTimeout(this.#quietly, SOON_MS);
      },
    });
  }
  #failed = (e: unknown) => {
    if (!this.#stopped.signal.aborted) this.#o.log(`Reading the library failed: ${(e as Error).message}`);
  };
  #quietly = () => void this.#now().catch(this.#failed);
  #now(): Promise<void> {
    if (this.#reading) this.#again = true;
    return (this.#reading ??= this.#read().finally(() => (this.#reading = undefined)));
  }
  async #read(): Promise<void> {
    const { client, core, changed: told, log } = this.#o;
    const { signal } = this.#stopped;
    do {
      this.#again = false;
      const libraries = await client.libraries();
      const ids: string[] = [];
      let changed = 0;
      for await (const items of indexPages(client, libraries, await readCollections(client, libraries))) {
        if (signal.aborted) return;
        changed += await core.put(items);
        ids.push(...items.map((i) => i.id));
      }
      if (signal.aborted) return;
      // Looking up every viewer again is a lot of work for Jellyfin, so only when there is a reason.
      const different = changed > 0 || core.items.size !== new Set(ids).size;
      await core.settle(ids);
      if (different) told();
      log(`Read ${ids.length} titles, ${changed} new or different`);
    } while (this.#again && !signal.aborted);
  }
  /** Starts nothing more. */
  stop(): void {
    this.#stopped.abort();
    clearInterval(this.#timer);
    clearTimeout(this.#soon);
    this.#unwatch();
  }
  /** Resolves once nothing is under way any more. */
  async ended(): Promise<void> {
    await this.#reading?.catch(() => {});
  }
}
