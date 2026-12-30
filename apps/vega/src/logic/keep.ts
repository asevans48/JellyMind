import type { KeptFile } from '@jellymind/viewer';

/** What Vega's own storage can do. It belongs to this app alone, but is not encrypted. */
export interface DeviceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** One thing that is kept, which can also be taken away. */
export interface KeptHere<T> extends KeptFile<T> { forget(): void }

/**
 * Reads from the storage once, and answers from memory after that, as the shared code expects of a file. Writes follow
 * in order. One that fails is not a reason to stop: the app goes on, and has forgotten it at the next start.
 */
export class Keep {
  readonly #storage: DeviceStorage;
  #last: Promise<void> = Promise.resolve();
  constructor(storage: DeviceStorage) {
    this.#storage = storage;
  }
  async open<T>(name: string): Promise<KeptHere<T>> {
    let value: T | undefined;
    try {
      const text = await this.#storage.getItem(name);
      value = text === null ? undefined : (JSON.parse(text) as T);
    } catch {
      // Missing or damaged is the same: there is nothing to go on from.
    }
    return {
      read: () => value,
      write: (now) => {
        value = now;
        const text = JSON.stringify(now);
        this.#next(() => this.#storage.setItem(name, text));
      },
      forget: () => {
        value = undefined;
        this.#next(() => this.#storage.removeItem(name));
      },
    };
  }
  #next(work: () => Promise<void>): void {
    // The value may be a sign-in, so nothing about it is said.
    this.#last = this.#last.then(work).catch(() => console.warn('This device did not keep something'));
  }
  /** Over once everything asked for so far has been written. */
  settled(): Promise<void> {
    return this.#last;
  }
}
