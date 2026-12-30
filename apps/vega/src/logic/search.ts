import type { QueryPlan } from '@jellymind/contracts';
import { chipsOf } from '@jellymind/app-logic';
import type { Answer, IndexState, Match } from '@jellymind/viewer';

/** Where a search looks. */
export interface Seeker {
  /** In what this television has read already. */
  here(text: string): Match[];
  /** What the index on the JellyMind server can do at this moment. Fails when it cannot be asked. */
  able(): Promise<IndexState>;
  /** With `plan` that is what is looked for, and the text is not read again. */
  ask(text: string, signal: AbortSignal, plan?: QueryPlan): Promise<Answer>;
  /** Reads a longer request with the language model. Undefined when that changes nothing. */
  think(text: string, signal: AbortSignal): Promise<Answer | undefined>;
}
export interface SearchState {
  text: string;
  /** `quick` shows what is known here while the server is asked. */
  phase: 'idle' | 'quick' | 'done';
  titles: readonly Match[];
  episodes: readonly Match[];
  /** Which kind of search it was, in words. */
  how: string;
  /** What the text was understood as, each to be taken away by itself. */
  chips: ReturnType<typeof chipsOf>;
  /** The language model is still reading. */
  thinking: boolean;
  /** Named to be played, such as "play Cold Pier". */
  start?: Answer['start'];
  /** A command for a player, and nothing is playing. */
  command: boolean;
}
const NOTHING: SearchState = { text: '', phase: 'idle', titles: [], episodes: [], how: '', chips: [], thinking: false, command: false };

/** A letter can follow at any moment. */
const PAUSE_MS = 400;
/** The language model waits for a longer pause, as those in the middle of a request are common. */
const THINK_MS = 1200;

const HERE = 'so only titles, genres and descriptions were searched';
/** What an index that answered can do. */
function kindOf({ llm }: IndexState, { meaning }: Answer): string {
  const how = meaning ? 'Searched by name and by meaning' : 'Searched by name and by word, as your server has no search by meaning yet';
  return llm ? how : `${how}. Without a language model, long requests are read word by word`;
}
/** Its own answers are plain errors, in words. Those of the network have names. */
const whyNot = (e: unknown) => (e instanceof Error && e.name === 'Error' && e.message ? e.message.replace(/\.$/, '') : 'Your JellyMind server could not be reached');

/** One search at a time: what is typed, what was found, and how. A new text ends the search that is still running. */
export class Search {
  readonly #seeker: Seeker;
  readonly #listeners = new Set<() => void>();
  #state = NOTHING;
  #running = new AbortController();
  /** Something was taken away from what was understood, so the same text again is another search. */
  #narrowed = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  constructor(seeker: Seeker) {
    this.#seeker = seeker;
  }
  state = (): SearchState => this.#state;
  subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };
  #set(change: Partial<SearchState>): void {
    this.#state = { ...this.#state, ...change };
    for (const f of this.#listeners) f();
  }

  /** Looks for it after a pause, or at once when the viewer has said that this is all. */
  look(words: string, now = false): void {
    const text = words.trim();
    const same = text === this.#state.text;
    if (same && !(now && (this.#state.phase === 'quick' || this.#narrowed))) return;
    this.close();
    this.#narrowed = false;
    if (!text) return this.#set(NOTHING);
    const quick = this.#seeker.here(text);
    // Until the server has answered, what was found before is better than an empty page.
    this.#set({ text, phase: 'quick', titles: quick.length ? quick : this.#state.titles, episodes: [], how: 'Searching…', chips: [], thinking: false, start: undefined, command: false });
    const { signal } = (this.#running = new AbortController());
    this.#timer = setTimeout(() => void this.#run(text, signal, now ? 0 : THINK_MS), now ? 0 : PAUSE_MS);
  }
  /** Once more without one of its chips. What was found stays until there is an answer. */
  without(plan: QueryPlan): void {
    this.close();
    this.#narrowed = true;
    this.#set({ how: 'Searching…', thinking: false });
    const { signal } = (this.#running = new AbortController());
    void this.#run(this.#state.text, signal, 0, plan);
  }
  async #run(text: string, signal: AbortSignal, pause: number, plan?: QueryPlan): Promise<void> {
    const instead = (why: string) => {
      if (!signal.aborted) this.#set({ phase: 'done', titles: this.#seeker.here(text), episodes: [], how: `${why}, ${HERE}`, chips: [], thinking: false });
    };
    let found: Answer;
    let able: IndexState;
    try {
      able = await this.#seeker.able();
      if (signal.aborted) return;
      if (!able.items) return instead('Your JellyMind server has not read your library yet');
      found = await this.#seeker.ask(text, signal, plan);
    } catch (e) {
      return instead(whyNot(e));
    }
    if (signal.aborted) return;
    this.#show(found, able);
    if (found.sure) return;
    this.#timer = setTimeout(() => {
      this.#set({ thinking: true });
      // Without a better reading, the first one stands.
      this.#seeker.think(text, signal).catch(() => undefined).then((better) => {
        if (signal.aborted) return;
        if (better) this.#show(better, able);
        else this.#set({ thinking: false });
      }, () => {});
    }, pause);
  }
  #show(found: Answer, able: IndexState): void {
    this.#set({ phase: 'done', titles: found.titles, episodes: found.episodes, how: kindOf(able, found), chips: chipsOf(found.plan), thinking: false, start: found.start, command: found.plan.intent === 'control' });
  }
  /** Gives up what is running. What was found stays. */
  close(): void {
    clearTimeout(this.#timer);
    this.#running.abort();
  }
}
