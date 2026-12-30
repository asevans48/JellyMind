import type { Home, IndexStatus } from '@jellymind/core';
import { askAs, RemoteIndex, type Ask } from '@jellymind/viewer';
import type { IndexView } from '../api.ts';
import { viewOf, type Index, type Phase } from './core-host.ts';

const BUSY_MS = 3000;
const IDLE_MS = 60_000;

/** The index on a JellyMind server. It checks the Jellyfin sign-in sent with every question, and answers only with what that viewer may see. */
export class RemoteCore implements Index {
  readonly #url: string;
  readonly #changed: ((view: IndexView) => void) | undefined;
  readonly #closed = new AbortController();
  readonly #ask: Ask;
  readonly #index: RemoteIndex<IndexStatus>;
  #phase: Phase = 'starting';
  #problem: string | undefined;
  #timer: NodeJS.Timeout | undefined;

  /** Without `changed` it only answers `check`, and says nothing by itself. */
  constructor(url: string, who: { token: string; userId: string }, changed?: (view: IndexView) => void) {
    this.#url = url;
    this.#ask = askAs(url, who, this.#closed.signal);
    this.#index = new RemoteIndex(this.#ask);
    this.#changed = changed;
    if (changed) void this.#watch();
  }

  /** Tries once. Tells whether the server can be used. */
  async check(): Promise<void> {
    await this.#index.check();
  }
  async #watch(): Promise<void> {
    try {
      await this.check();
      this.#phase = 'open';
      this.#problem = undefined;
    } catch (e) {
      this.#phase = 'failed';
      this.#problem = (e as Error).name === 'Error' ? (e as Error).message : 'The JellyMind server could not be reached';
    }
    if (this.#closed.signal.aborted) return;
    const view = this.view();
    this.#changed?.(view);
    this.#timer = setTimeout(() => void this.#watch(), view.state === 'ready' ? IDLE_MS : BUSY_MS);
  }

  view(): IndexView {
    return { ...viewOf(this.#phase, this.#index.state), server: new URL(this.#url).host, ...(this.#problem ? { problem: this.#problem } : {}) };
  }
  get thinks(): boolean {
    return this.#index.thinks;
  }
  /** The server follows Jellyfin by itself. */
  async sync(): Promise<void> {}
  read: Index['read'] = (text, lists) => this.#index.read(text, lists);
  hear = (pcm: Uint8Array): Promise<string> => this.#ask('POST', 'hear', pcm, undefined, 60_000);
  plan: Index['plan'] = (text, lists) => this.#index.plan(text, lists);
  find: Index['find'] = (plan, options) => this.#index.find(plan, options);
  home: Index['home'] = (taste): Promise<Home | undefined> => this.#ask('POST', 'home', taste);
  similar: Index['similar'] = (id, limit) => this.#index.similar(id, limit);
  standouts: Index['standouts'] = (id, atLeast) => this.#index.standouts(id, atLeast);
  genres: Index['genres'] = () => this.#index.genres();
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#closed.abort();
  }
}
