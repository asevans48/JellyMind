import type { Core } from '@jellymind/core';
import type { JellyfinClient } from '@jellymind/jellyfin';
import { indexPages, readCollections } from '@jellymind/sync';

const EVERY_MS = 15 * 60_000;
/** Jellyfin tells of changes in bursts. */
const SOON_MS = 5000;
/** Longer than any connection takes that is going to be made. */
const LISTEN_MS = 3000;
/** A connection that is lost again and again must not make this read all the time. */
const GAP_MS = 5 * 60_000;

export interface ReadingOptions {
  client: JellyfinClient;
  core: Core;
  /** What people may see has changed too. */
  changed: () => void;
  log: (line: string) => void;
  soonMs?: number;
  listenMs?: number;
  gapMs?: number;
}
/**
 * Keeps the index like the library: reads all of it now, every quarter of an hour, and soon after Jellyfin tells of a change.
 *
 * It listens first and reads then, so that nothing falls between the two. What it is told while it reads makes it read
 * once more. Whenever it did not listen for a while after a reading began, it reads once more as soon as it does again.
 */
export class Reading {
  readonly #o: ReadingOptions;
  readonly #stopped = new AbortController();
  readonly #timer: NodeJS.Timeout;
  readonly #unwatch: () => void;
  #soon: NodeJS.Timeout | undefined;
  #gap: NodeJS.Timeout | undefined;
  #gapAt = -Infinity;
  /** A reading has begun, so what happens while nobody listens can be missed. */
  #begun = false;
  #reading: Promise<void> | undefined;
  #again = false;
  /** The first time through. */
  readonly first: Promise<void>;

  constructor(options: ReadingOptions) {
    this.#o = options;
    const { client, soonMs = SOON_MS, listenMs = LISTEN_MS, gapMs = GAP_MS } = options;
    let go!: () => void;
    const listening = new Promise<void>((done) => (go = done));
    this.#unwatch = client.watch({
      onLibraryChanged: () => {
        clearTimeout(this.#soon);
        this.#soon = setTimeout(this.#quietly, soonMs);
      },
      onStatus: (status) => {
        // Refused, too. Then it is read without listening, and again when that works after all.
        go();
        if (status !== 'open' || !this.#begun) return;
        clearTimeout(this.#gap);
        this.#gap = setTimeout(() => {
          this.#gapAt = performance.now();
          this.#quietly();
        }, Math.max(soonMs, this.#gapAt + gapMs - performance.now()));
      },
    });
    // Something in between may swallow the question.
    const enough = setTimeout(go, listenMs);
    this.#stopped.signal.addEventListener('abort', go, { once: true });
    this.first = listening.then(() => {
      clearTimeout(enough);
      return this.#stopped.signal.aborted ? undefined : this.#now();
    });
    this.first.catch(this.#failed);
    this.#timer = setInterval(this.#quietly, EVERY_MS);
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
      this.#begun = true;
      // This reading sees what those were for.
      clearTimeout(this.#soon);
      clearTimeout(this.#gap);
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
    clearTimeout(this.#gap);
    this.#unwatch();
  }
  /** Resolves once nothing is under way any more. */
  async ended(): Promise<void> {
    await this.first.catch(() => {});
    await this.#reading?.catch(() => {});
  }
}
