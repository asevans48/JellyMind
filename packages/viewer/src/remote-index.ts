import { complete, type Found, type Hit, type PlanAnswer, type Reading } from '@jellymind/app-logic';
import type { QueryPlan } from '@jellymind/contracts';
import type { Ask } from './ask.ts';
import type { Limits, Mind } from './prompt.ts';

/** What every app needs to know of an index before it asks. The server tells more. */
export interface IndexState {
  /** Titles and episodes in it. */
  items: number;
  /** Movies and shows are covered, so meaning and similar titles work. */
  usable: boolean;
  /** There is a language model. */
  llm: boolean;
}

/** The questions an app asks the index on a JellyMind server. `State` is as much of its status as the app reads. */
export class RemoteIndex<State extends IndexState = IndexState> implements Mind {
  readonly #ask: Ask;
  #state: State | undefined;
  #thinking = new AbortController();
  constructor(ask: Ask) {
    this.#ask = ask;
  }

  /** As the server told it last. Undefined before it ever did. */
  get state(): State | undefined {
    return this.#state;
  }
  get thinks(): boolean {
    return this.#state?.llm ?? false;
  }
  async check(): Promise<State> {
    return (this.#state = await this.#ask<State>('GET', 'status'));
  }
  /** The same questions, given up once the signal says so. */
  during(signal: AbortSignal): Mind {
    const one = new RemoteIndex<State>((method, route, body, own, wait) => this.#ask(method, route, body, own ? AbortSignal.any([signal, own]) : signal, wait));
    one.#state = this.#state;
    return one;
  }
  read = async (text: string, lists: string[]): Promise<Reading> => {
    const { plan, sure } = await this.#ask<Reading>('POST', 'read', { text, lists });
    return { plan: complete(plan), sure };
  };
  /** Only the last one asked for is waited for. A language model takes its time, and a server may have just one. */
  plan = async (text: string, lists: string[]): Promise<QueryPlan | undefined> => {
    this.#thinking.abort();
    this.#thinking = new AbortController();
    const plan = await this.#ask<QueryPlan | undefined>('POST', 'plan', { text, lists }, this.#thinking.signal, 60_000);
    return plan && complete(plan);
  };
  find = (plan: QueryPlan, options: Limits): Promise<PlanAnswer> => this.#ask('POST', 'find', { plan, ...options });
  similar = (id: string, limit: number): Promise<Found[]> => this.#ask('GET', `similar?${new URLSearchParams({ id, limit: String(limit) })}`);
  /** Undefined for a title the index does not know. */
  standouts = (id: string, atLeast: number): Promise<Hit[] | undefined> => this.#ask('GET', `standouts?${new URLSearchParams({ id, atLeast: String(atLeast) })}`);
  /** Genres JellyMind added to titles. */
  genres = (): Promise<Record<string, string[]>> => this.#ask('GET', 'genres');
}
