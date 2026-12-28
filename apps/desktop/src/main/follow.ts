export interface FollowOptions {
  /** Changes when a title is added, removed or edited on the server. */
  fingerprint(): Promise<string>;
  /** Reads the library again, and with `titles` brings the index in line too. */
  read(titles: boolean): Promise<void>;
  everyMs?: number;
  /** The server tells of changes in bursts. */
  soonMs?: number;
}
/** Lists and watch history are not in the fingerprint, so now and then everything is read. */
const FULL_EVERY = 12;

/** Keeps up with the server: at once when it tells of a change, and by looking at intervals for what it did not tell. */
export class Follower {
  readonly #o: FollowOptions;
  readonly #soonMs: number;
  readonly #clock: NodeJS.Timeout;
  #soon: NodeJS.Timeout | undefined;
  /** What the last complete reading was of. Undefined when that is not known, so the next look reads. */
  #mark: string | undefined;
  #titles = false;
  #looks = 0;
  #busy: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(o: FollowOptions) {
    this.#o = o;
    this.#soonMs = o.soonMs ?? 4000;
    this.#clock = setInterval(() => void this.look(), o.everyMs ?? 5 * 60_000);
  }

  /** Something changed, or may have while nobody listened. */
  changed(titles: boolean): void {
    if (this.#closed) return;
    this.#titles ||= titles;
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => {
      const all = this.#titles;
      this.#titles = false;
      void this.#next(() => this.#read(all));
    }, this.#soonMs);
  }
  /** Asks for the fingerprint, and reads only if it is another one. */
  look(): Promise<void> {
    return this.#next(async () => {
      const mark = await this.#o.fingerprint();
      if (mark !== this.#mark || ++this.#looks >= FULL_EVERY) await this.#read(true, mark);
    });
  }
  close(): void {
    this.#closed = true;
    clearInterval(this.#clock);
    clearTimeout(this.#soon);
  }

  /** One at a time. A server that is away is asked again at the next look. */
  #next(job: () => Promise<void>): Promise<void> {
    return (this.#busy = this.#busy.then(() => (this.#closed ? undefined : job())).catch(() => {}));
  }
  async #read(titles: boolean, mark?: string): Promise<void> {
    if (!titles) return this.#o.read(false);
    // Taken before reading, so a change made meanwhile shows at the next look.
    this.#mark = undefined;
    const now = mark ?? (await this.#o.fingerprint());
    await this.#o.read(true);
    this.#mark = now;
    this.#looks = 0;
  }
}
