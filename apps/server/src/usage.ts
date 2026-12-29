/** What the server process takes from the machine. */
export interface Usage {
  /** Bytes in memory, models and database included. */
  memory: number;
  /** Bytes of that in use by JavaScript. */
  heap: number;
  /** Seconds of processor time since the start. */
  processor: number;
  /** Share of one processor over the last minute: 0.5 is half of one, 2 is two of them. */
  processorLastMinute: number;
  /** Seconds since the start. */
  uptime: number;
  /** Bytes of the database file. Missing with Postgres. */
  database?: number | undefined;
}

const EVERY_MS = 5000;
const MINUTE_MS = 60_000;
const used = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1e6;
};

/** Notes the processor time now and then, so that the last minute can be told from the rest. */
export class Meter {
  readonly #read: () => number;
  readonly #now: () => number;
  readonly #notes: { at: number; used: number }[];
  readonly #timer: NodeJS.Timeout;
  constructor(read: () => number = used, now: () => number = () => performance.now()) {
    this.#read = read;
    this.#now = now;
    this.#notes = [{ at: now(), used: read() }];
    this.#timer = setInterval(() => this.note(), EVERY_MS).unref();
  }
  note(): void {
    this.#notes.push({ at: this.#now(), used: this.#read() });
    while (this.#notes[1] && this.#now() - this.#notes[1].at >= MINUTE_MS) this.#notes.shift();
  }
  lastMinute(): number {
    const [first] = this.#notes;
    const seconds = first ? (this.#now() - first.at) / 1000 : 0;
    return first && seconds > 0 ? Math.round(((this.#read() - first.used) / seconds) * 1000) / 1000 : 0;
  }
  usage(database: number | undefined): Usage {
    const { rss, heapUsed } = process.memoryUsage();
    return {
      memory: rss, heap: heapUsed, processor: Math.round(this.#read() * 10) / 10, processorLastMinute: this.lastMinute(), uptime: Math.round(process.uptime()),
      ...(database === undefined ? {} : { database }),
    };
  }
  close(): void {
    clearInterval(this.#timer);
  }
}
