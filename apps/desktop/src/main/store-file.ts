import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { KeptFile } from '@jellymind/viewer';

/** One JSON file, whole. A crash leaves the old one. */
export class JsonFile<T> implements KeptFile<T> {
  readonly #path: string | undefined;
  constructor(path?: string) {
    this.#path = path;
  }
  read(): T | undefined {
    try {
      return this.#path ? (JSON.parse(readFileSync(this.#path, 'utf8')) as T) : undefined;
    } catch {
      return undefined;
    }
  }
  write(value: T): void {
    if (!this.#path) return;
    mkdirSync(dirname(this.#path), { recursive: true });
    writeFileSync(`${this.#path}.new`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${this.#path}.new`, this.#path);
  }
}
