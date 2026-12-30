import { createHash } from 'node:crypto';

export interface Viewer {
  userId: string;
  /** On the media server, as it says itself. */
  administrator: boolean;
  /** Every id this viewer may see. Nothing else is ever sent to them. */
  visible: ReadonlySet<string>;
}
/** Asks Jellyfin who a token belongs to and what they may see. Undefined when it does not accept them. */
export type Lookup = (token: string, user: string | undefined) => Promise<Viewer | undefined>;

const KEEP_MS = 5 * 60_000;
const REFUSED_MS = 30_000;
/** Whoever is still here this long before the end is looked up again meanwhile, so nobody who stays has to wait for it. */
const RENEW_MS = 90_000;
const MOST = 200;

interface Entry { until: number; viewer: Promise<Viewer | undefined>; renewing?: boolean }

/**
 * Remembers viewers for a few minutes, so Jellyfin is not asked before every answer. A change to what
 * someone may see, or a token taken away, counts within that time. Tokens are kept only as hashes.
 */
export class Viewers {
  readonly #lookup: Lookup;
  readonly #now: () => number;
  readonly #known = new Map<string, Entry>();

  constructor(lookup: Lookup, now: () => number = Date.now) {
    this.#lookup = lookup;
    this.#now = now;
  }
  find(token: string, user: string | undefined): Promise<Viewer | undefined> {
    const key = createHash('sha256').update(JSON.stringify([token, user ?? ''])).digest('hex');
    const known = this.#known.get(key);
    if (known && known.until > this.#now()) {
      if (known.until - this.#now() < RENEW_MS) this.#renew(key, known, token, user);
      return known.viewer;
    }
    this.#known.delete(key);
    const entry: Entry = { until: this.#now() + KEEP_MS, viewer: this.#lookup(token, user) };
    this.#known.set(key, entry);
    entry.viewer.then(
      (v) => {
        if (!v) entry.until = this.#now() + REFUSED_MS;
      },
      // Jellyfin did not answer, which says nothing about the token.
      () => this.#known.get(key) === entry && this.#known.delete(key),
    );
    const oldest = this.#known.keys().next().value;
    if (this.#known.size > MOST && oldest) this.#known.delete(oldest);
    return entry.viewer;
  }
  /** The old answer counts until its time is over, or until the new one is there. */
  #renew(key: string, known: Entry, token: string, user: string | undefined): void {
    if (known.renewing) return;
    known.renewing = true;
    const until = this.#now() + KEEP_MS;
    void known.viewer.then(async (old) => {
      if (!old) return;
      const viewer = await this.#lookup(token, user);
      if (this.#known.get(key) === known) this.#known.set(key, { until: viewer ? until : this.#now() + REFUSED_MS, viewer: Promise.resolve(viewer) });
    }).catch(() => {});
  }
  /** The library changed, so what people may see has too. */
  forget(): void {
    this.#known.clear();
  }
}
