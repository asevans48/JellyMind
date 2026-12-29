import type { QueryPlan } from '@jellymind/contracts';
import type { Found, Home, IndexStatus, PlanAnswer, Reading } from '@jellymind/core';
import type { IndexView } from '../api.ts';
import { viewOf, type Index, type Phase } from './core-host.ts';

const BUSY_MS = 3000;
const IDLE_MS = 60_000;

/** The index on a JellyMind server. It checks the Jellyfin sign-in sent with every question, and answers only with what that viewer may see. */
export class RemoteCore implements Index {
  readonly #url: string;
  readonly #headers: Record<string, string>;
  readonly #changed: ((view: IndexView) => void) | undefined;
  readonly #closed = new AbortController();
  #status: IndexStatus | undefined;
  #phase: Phase = 'starting';
  #problem: string | undefined;
  #timer: NodeJS.Timeout | undefined;
  #thinking = new AbortController();

  /** Without `changed` it only answers `check`, and says nothing by itself. */
  constructor(url: string, who: { token: string; userId: string }, changed?: (view: IndexView) => void) {
    this.#url = url;
    this.#headers = { Authorization: `Bearer ${who.token}`, 'X-JellyMind-User': who.userId, 'Content-Type': 'application/json' };
    this.#changed = changed;
    if (changed) void this.#watch();
  }

  async #ask<T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal, wait = 15_000): Promise<T> {
    const response = await fetch(`${this.#url}/v1/${route}`, {
      method, headers: this.#headers, redirect: 'error', ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      signal: AbortSignal.any([this.#closed.signal, AbortSignal.timeout(wait), ...(signal ? [signal] : [])]),
    });
    const reply = (await response.json().catch(() => ({}))) as { ok?: T; problem?: string };
    if (!response.ok || !('ok' in reply)) throw new Error(reply.problem ?? 'That is not a JellyMind server');
    // JSON has no undefined, so "nothing" arrives as null.
    return (reply.ok ?? undefined) as T;
  }
  /** Tries once. Tells whether the server can be used. */
  async check(): Promise<void> {
    this.#status = await this.#ask<IndexStatus>('GET', 'status');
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
    return { ...viewOf(this.#phase, this.#status), server: new URL(this.#url).host, ...(this.#problem ? { problem: this.#problem } : {}) };
  }
  get thinks(): boolean {
    return this.#status?.llm ?? false;
  }
  /** The server follows Jellyfin by itself. */
  async sync(): Promise<void> {}
  read = (text: string, lists: string[]): Promise<Reading> => this.#ask('POST', 'read', { text, lists });
  hear = (pcm: Uint8Array): Promise<string> => this.#ask('POST', 'hear', pcm, undefined, 60_000);
  plan = (text: string, lists: string[]): Promise<QueryPlan | undefined> => {
    this.#thinking.abort();
    this.#thinking = new AbortController();
    return this.#ask('POST', 'plan', { text, lists }, this.#thinking.signal, 60_000);
  };
  find = (plan: QueryPlan, options: { only?: string[] | undefined; not?: string[] | undefined }): Promise<PlanAnswer> => this.#ask('POST', 'find', { plan, ...options });
  home: Index['home'] = (taste): Promise<Home | undefined> => this.#ask('POST', 'home', taste);
  similar = (id: string, limit: number): Promise<Found[]> => this.#ask('GET', `similar?${new URLSearchParams({ id, limit: String(limit) })}`);
  standouts: Index['standouts'] = (id, atLeast) => this.#ask('GET', `standouts?${new URLSearchParams({ id, atLeast: String(atLeast) })}`);
  genres = (): Promise<Record<string, string[]>> => this.#ask('GET', 'genres');
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#closed.abort();
  }
}
