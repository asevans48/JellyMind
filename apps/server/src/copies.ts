import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SearchStore } from '@jellymind/store';

const HOUR_MS = 3_600_000;
/** A machine that is off at night has no fixed hour, so it is looked at now and then whether a copy is due. */
const LOOK_MS = 10 * 60_000;
const NAME = /^jellymind-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z\.duckdb$/;

export interface Copy { name: string; path: string; at: Date }
const nameAt = (at: Date) => `jellymind-${at.toISOString().slice(0, 19).replaceAll(':', '-')}Z.duckdb`;

/** Newest first. Files of any other name are nobody's business here. */
export function copiesIn(folder: string): Copy[] {
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    // None was made yet.
  }
  return names.flatMap((name) => {
    const [, day, h, m, s] = NAME.exec(name) ?? [];
    return day ? [{ name, path: join(folder, name), at: new Date(`${day}T${h}:${m}:${s}Z`) }] : [];
  }).toSorted((a, b) => b.at.getTime() - a.at.getTime());
}

export interface CopiesOptions {
  store: SearchStore;
  folder: string;
  everyHours: number;
  /** The older ones are deleted. */
  keep: number;
  log: (line: string) => void;
  now?: () => Date;
}
/** Copies of a database file on a schedule. What viewers own is in it, and cannot be made again. */
export class Copies {
  readonly #o: CopiesOptions;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  constructor(options: CopiesOptions) {
    this.#o = options;
    const { store, everyHours, keep, log } = options;
    if (!store.copyTo) log('The database is Postgres, so copies of it are up to whoever looks after that');
    else if (everyHours > 0 && keep > 0) this.#later();
    else log('No copies of the database are made, because the settings say so');
  }
  #later(): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => void this.makeIfDue().finally(() => this.#later()), Math.min(LOOK_MS, this.#o.everyHours * HOUR_MS));
  }
  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  /** Answers whether one was made. */
  async makeIfDue(): Promise<boolean> {
    const { store, folder, everyHours, keep, log, now = () => new Date() } = this.#o;
    const at = now();
    const [newest] = copiesIn(folder);
    // A clock that was set back must not stop copies for as long as it was ahead.
    if (newest && Math.abs(at.getTime() - newest.at.getTime()) < everyHours * HOUR_MS) return false;
    try {
      const started = performance.now();
      mkdirSync(folder, { recursive: true });
      const name = nameAt(at);
      await store.copyTo?.(join(folder, name));
      log(`Copied the database to ${name} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
      for (const old of copiesIn(folder).slice(keep)) rmSync(old.path, { force: true });
      return true;
    } catch (e) {
      if (!this.#stopped) log(`The database could not be copied: ${(e as Error).message}`);
      return false;
    }
  }
}
