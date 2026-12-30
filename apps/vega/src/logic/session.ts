import type { Copy } from '@jellymind/viewer';
import { clientFor, findServer, quickConnect, signIn, type Connection, type Device, type FoundServer } from './connect.ts';
import type { Keep, KeptHere } from './keep.ts';
import { explain, refused } from './problems.ts';
import { Viewer } from './viewer.ts';

export type Quick = { state: 'asking' } | { state: 'code'; code: string } | { state: 'failed'; problem: string };
export type State =
  | { phase: 'starting' }
  /** Asks for the address of the JellyMind server. */
  | { phase: 'connect'; address: string; busy: boolean; problem?: string }
  | { phase: 'sign-in'; server: FoundServer; readOnly: boolean; busy: boolean; quick: Quick; problem?: string }
  | { phase: 'loading'; name: string }
  /** Signed in before, but the library cannot be read now. */
  | { phase: 'away'; server: FoundServer; problem: string; busy: boolean }
  | { phase: 'ready'; viewer: Viewer };

export interface SessionOptions {
  keep: Keep;
  version: string;
  /** How often Jellyfin is asked whether a code was approved. */
  everyMs?: number;
  /** How long after a failure the library is tried again. */
  retryMs?: number;
}
const RETRY_MS = 10_000;

/** From the first start to a library on the screen, and back out again. The screens only show its state. */
export class Session {
  readonly #o: SessionOptions;
  readonly #listeners = new Set<() => void>();
  #state: State = { phase: 'starting' };
  #connection: KeptHere<Connection> | undefined;
  /** `of` says whose it is. */
  #copy: KeptHere<Copy & { of?: string }> | undefined;
  #address: KeptHere<string> | undefined;
  #device: Device = { id: '', version: '' };
  /** Ends what the sign-in screen has going on. */
  #waiting: AbortController | undefined;
  /** Counts what the viewer started, so that a late answer to something older changes nothing. */
  #turn = 0;

  constructor(options: SessionOptions) {
    this.#o = options;
  }
  state = (): State => this.#state;
  subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };
  #set(state: State): void {
    this.#state = state;
    for (const f of this.#listeners) f();
  }

  async start(): Promise<void> {
    const { keep, version } = this.#o;
    const id = await keep.open<string>('device-id');
    // One device to Jellyfin, however often the app is started.
    if (!id.read()) id.write(crypto.randomUUID());
    this.#device = { id: id.read() ?? '', version };
    this.#address = await keep.open<string>('address');
    this.#copy = await keep.open('copy');
    this.#connection = await keep.open('connection');
    if (this.#connection.read()) await this.retry();
    else this.#askAddress();
  }
  #askAddress(problem?: string): void {
    this.#set({ phase: 'connect', address: this.#address?.read() ?? '', busy: false, ...(problem ? { problem } : {}) });
  }

  /** Opens the library with the sign-in that was kept. */
  async retry(): Promise<void> {
    const c = this.#connection?.read();
    if (!c) return this.#askAddress();
    if (this.#state.phase === 'away') this.#set({ ...this.#state, busy: true });
    else this.#set({ phase: 'loading', name: c.server.jellyfin.name });
    const turn = ++this.#turn;
    try {
      await this.#open(c, turn);
    } catch (e) {
      if (turn !== this.#turn) return;
      if (refused(e)) {
        this.#connection?.forget();
        this.#signInTo(c.server, c.readOnly, 'Your sign-in is not valid any more. Sign in again');
      } else {
        this.#set({ phase: 'away', server: c.server, problem: explain(e), busy: false });
        // A television that was just switched on has no network yet.
        setTimeout(() => {
          if (turn === this.#turn) void this.retry();
        }, this.#o.retryMs ?? RETRY_MS);
      }
    }
  }
  async #open(c: Connection, turn: number): Promise<void> {
    const of = `${c.server.url} ${c.userId}`;
    const copy = this.#copy;
    const viewer = await Viewer.open(clientFor(c, this.#device), c, {
      // What another viewer or server had is not this one's.
      read: () => (copy?.read()?.of === of ? copy.read() : undefined),
      // An answer that comes in after signing out must not be kept.
      write: (now) => {
        if (turn === this.#turn) copy?.write({ ...now, of });
      },
    });
    if (turn !== this.#turn) return viewer.close();
    this.#set({ phase: 'ready', viewer });
  }

  async connect(typed: string): Promise<void> {
    if (this.#state.phase !== 'connect' || this.#state.busy) return;
    this.#set({ phase: 'connect', address: typed, busy: true });
    const turn = ++this.#turn;
    try {
      const server = await findServer(typed);
      if (turn !== this.#turn) return;
      this.#address?.write(server.url);
      this.#signInTo(server, true);
    } catch (e) {
      if (turn === this.#turn) this.#set({ phase: 'connect', address: typed, busy: false, problem: explain(e) });
    }
  }
  /** Another server than the one that was found, or that does not answer. */
  otherServer(): void {
    this.#turn++;
    this.#waiting?.abort();
    this.#connection?.forget();
    this.#copy?.forget();
    this.#askAddress();
  }

  #signInTo(server: FoundServer, readOnly: boolean, problem?: string): void {
    this.#set({ phase: 'sign-in', server, readOnly, busy: false, quick: { state: 'asking' }, ...(problem ? { problem } : {}) });
    void this.askForCode();
  }
  #change(change: Partial<Extract<State, { phase: 'sign-in' }>>): void {
    if (this.#state.phase === 'sign-in') this.#set({ ...this.#state, ...change });
  }
  setReadOnly(readOnly: boolean): void {
    this.#change({ readOnly });
  }
  /** Shows a code and waits until it is approved. */
  async askForCode(): Promise<void> {
    if (this.#state.phase !== 'sign-in') return;
    this.#waiting?.abort();
    const mine = (this.#waiting = new AbortController());
    this.#change({ quick: { state: 'asking' } });
    try {
      const found = await quickConnect(this.#state.server, this.#device, {
        over: mine.signal, code: (code) => this.#change({ quick: { state: 'code', code } }), ...(this.#o.everyMs ? { everyMs: this.#o.everyMs } : {}),
      });
      if (found && !mine.signal.aborted) await this.#finish(found);
    } catch (e) {
      if (!mine.signal.aborted) this.#change({ quick: { state: 'failed', problem: explain(e) } });
    }
  }
  async signIn(username: string, password: string): Promise<void> {
    if (this.#state.phase !== 'sign-in' || this.#state.busy) return;
    const { problem: _, ...rest } = this.#state;
    if (!username.trim()) return this.#set({ ...rest, problem: 'Fill in your name first' });
    this.#set({ ...rest, busy: true });
    const turn = ++this.#turn;
    try {
      const found = await signIn(rest.server, this.#device, username.trim(), password);
      if (turn !== this.#turn) return;
      this.#waiting?.abort();
      await this.#finish(found);
    } catch (e) {
      if (turn === this.#turn) this.#change({ busy: false, problem: explain(e) });
    }
  }
  /** Opens the library and keeps the sign-in. The password is never kept. */
  async #finish(found: Omit<Connection, 'readOnly'>): Promise<void> {
    if (this.#state.phase !== 'sign-in') return;
    const { server, readOnly } = this.#state;
    const c: Connection = { ...found, readOnly };
    this.#waiting?.abort();
    const turn = ++this.#turn;
    this.#set({ phase: 'loading', name: server.jellyfin.name });
    try {
      await this.#open(c, turn);
      if (turn === this.#turn) this.#connection?.write(c);
    } catch (e) {
      if (turn === this.#turn) this.#signInTo(server, readOnly, explain(e));
    }
  }

  /** Forgets the sign-in on this television. The address stays, as typing it again is a chore. */
  signOut(): void {
    this.#turn++;
    this.#waiting?.abort();
    if (this.#state.phase === 'ready') this.#state.viewer.close();
    this.#connection?.forget();
    this.#copy?.forget();
    this.#askAddress();
  }
}
