import type { Card } from '@jellymind/app-logic';
import type { PlaybackPlan } from '@jellymind/jellyfin';
import type { Choice, Film, Following, OnAir, Track } from './film.ts';
import { explain, hopeless } from './problems.ts';

/** Opens a title: from where it was left or from its start, and on a channel or by itself. */
export type Open = (id: string, fromStart: boolean, on?: OnAir) => Promise<Film>;
/** The video on the screen. */
export interface Showing {
  play(): void;
  pause(): void;
  jump(to: number): void;
  readonly time: number;
  readonly paused: boolean;
  /** Settles once it asks the server for nothing more. */
  close(): Promise<void>;
}
export type Happening = 'landed' | 'ended' | 'failed' | 'paused' | 'playing';
/** Puts a plan on the screen. It starts by itself, at the plan's own place. */
export type Show = (plan: PlaybackPlan, happened: (what: Happening) => void) => Promise<Showing>;

export interface Menu {
  columns: { title: string; tracks: { index: number | null; label: string; chosen: boolean }[] }[];
  /** Which column the viewer is in, and how far down each. */
  column: number;
  at: number[];
}
/** What the viewer stands on. `skip` is the offer beside the picture. */
export type Spot = 'bar' | 'skip' | 'tracks' | 'next' | 'yes' | 'no';
export interface PlayerState {
  phase: 'opening' | 'playing' | 'failed' | 'ended' | 'closed';
  title: string;
  subtitle: string;
  duration: number;
  at: number;
  paused: boolean;
  /** Nothing moves, though it should. */
  waiting: boolean;
  controls: boolean;
  spot: Spot;
  /** Which offer there is: past the opening titles, or on to the next episode. */
  offer?: 'intro' | 'next' | undefined;
  menu?: Menu | undefined;
  buttons: ('tracks' | 'next')[];
  problem: string;
  /** Whether trying again could help. */
  mayRetry: boolean;
  /** At the end. Undefined while it is being looked for. */
  next?: Card | undefined;
  /** It was chosen because it is like this one, and does not simply follow it. */
  alike: boolean;
  /** The channel that plays, by its name. */
  channel?: string | undefined;
  /** Until the next one starts. Undefined when the viewer said not to. */
  seconds?: number | undefined;
}
export type Key = 'left' | 'right' | 'up' | 'down' | 'select' | 'play' | 'back' | 'ahead';

/** Vega can stay black without an error, so nothing moving for this long is one. A small server needs a while for its first piece. */
export const PATIENCE_MS = 30_000;
/** Shown only when it lasts. */
const HICCUP_MS = 700;
const HIDE_MS = 4000;
const LOOK_MS = 250;
/** Quick presses become one jump, as each can make Jellyfin start converting anew. */
const GATHER_MS = 450;
const REPORT_MS = 10_000;
/** Right after a jump the player still tells where it was before. */
const LANDED_MS = 2500;
const [STEP, LEAP] = [10, 30];
const COUNTDOWN = 10;
/** A jump that is not told to have landed by then is not waited for. */
const JUMP_MS = 8000;
/** For what must come to an end even if the player or the network does not answer. */
const LET_GO_MS = 5000;

const within = (work: Promise<unknown>, ms: number) => new Promise<void>((done) => {
  const timer = setTimeout(done, ms);
  const over = () => (clearTimeout(timer), done());
  work.then(over, over);
});

/**
 * Plays a title and whatever follows it. Holds the state that the screen shows, and answers the keys of the remote. The
 * order of leaving is always the same: the player stops, then Jellyfin is told to stop converting, then the place is kept.
 */
export class Player {
  readonly #open: Open;
  readonly #show: Show;
  readonly #listeners = new Set<() => void>();
  #state: PlayerState = {
    phase: 'opening', title: '', subtitle: '', duration: 0, at: 0, paused: false, waiting: true, controls: false, spot: 'bar', buttons: [], problem: '', mayRetry: false, alike: false,
  };
  #film: Film | undefined;
  /** What the channel plays after this. More than one, for when it cannot be asked again. */
  #ahead: Following[] = [];
  #choice: Choice = { subtitle: null };
  #plan: PlaybackPlan | undefined;
  /** The last one there was, for telling where the viewer stopped while another is on its way. */
  #last: PlaybackPlan | undefined;
  #showing: Showing | undefined;
  /** The one before it is off the screen. */
  #gone: Promise<void> = Promise.resolve();
  /** Where a jump leads, until the player is there. */
  #target: number | undefined;
  #landed = 0;
  /** Where to go once the jump under way has landed. */
  #then: number | undefined;
  /** When the last jump began. */
  #left = 0;
  /** What the player said last, to see whether it moves. */
  #heard = Number.NaN;
  #moved = 0;
  #reported = 0;
  /** Its start was told, so its end has to be. */
  #begun = false;
  /** How long a key has been held. */
  #held = 0;
  /** Select was pressed on "Back". Left before the key is let go, the page behind would take that as a press on its own button. */
  #leaving = false;
  #gather: ReturnType<typeof setTimeout> | undefined;
  #hide: ReturnType<typeof setTimeout> | undefined;
  #look: ReturnType<typeof setInterval> | undefined;
  #count: ReturnType<typeof setTimeout> | undefined;
  /** Counts what was started, so that a late answer to something older changes nothing. */
  #turn = 0;
  /** What is still being told to a server. */
  #telling = new Set<Promise<void>>();
  #retry: () => void = () => {};

  constructor(open: Open, show: Show) {
    this.#open = open;
    this.#show = show;
  }
  state = (): PlayerState => this.#state;
  subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };
  #set(change: Partial<PlayerState>): void {
    this.#state = { ...this.#state, ...change };
    for (const f of this.#listeners) f();
  }
  get #closed(): boolean {
    return this.#state.phase === 'closed';
  }

  /** What comes after this, as far as that is known. */
  get #following(): Card | undefined {
    return this.#film?.channel ? this.#ahead[0]?.card : this.#film?.next;
  }
  #buttons(film: Film): PlayerState['buttons'] {
    return [...(film.sounds.length > 1 || film.subtitles.length ? ['tracks' as const] : []), ...(this.#following ? ['next' as const] : [])];
  }
  /** Asked for with every title of a channel, once that has begun: what was passed over changes what follows. */
  async #lookAhead(film: Film): Promise<void> {
    // Without an answer, what was known before still holds.
    const found = await film.channel?.follows().catch(() => undefined);
    // One that is counting down to its start stays the one that starts.
    if (!found || film !== this.#film || this.#closed || (this.#state.phase === 'ended' && this.#state.next)) return;
    this.#ahead = found;
    if (this.#state.phase !== 'ended') this.#set({ buttons: this.#buttons(film) });
  }

  /** Opens a title and plays it. With `on` it is what a channel plays now, and the channel goes on from there. */
  async start(id: string, fromStart = false, on?: OnAir): Promise<void> {
    if (this.#closed) return;
    const turn = ++this.#turn;
    this.#choice = { subtitle: null };
    this.#film = undefined;
    this.#set({ phase: 'opening', waiting: true, paused: false, controls: false, spot: 'bar', menu: undefined, offer: undefined, next: undefined, seconds: undefined, problem: '' });
    try {
      const film = await this.#open(id, fromStart, on);
      if (turn !== this.#turn) return;
      this.#film = film;
      this.#set({ title: film.title, subtitle: film.subtitle, duration: film.duration, at: film.startAt, buttons: this.#buttons(film), channel: film.channel?.title });
      await this.#load(film.startAt);
    } catch (e) {
      if (turn === this.#turn) this.#fail(explain(e), !hopeless(e), () => void this.start(id, fromStart, on));
    }
  }

  /** Puts the film on the screen from there, with the tracks that were chosen. */
  async #load(from: number, before?: PlaybackPlan): Promise<void> {
    const film = this.#film;
    if (!film) return;
    const turn = ++this.#turn;
    this.#target = from;
    this.#then = undefined;
    this.#set({ phase: 'opening', at: from, waiting: true, paused: false });
    let plan: PlaybackPlan | undefined;
    try {
      plan = await film.plan(from, this.#choice, before);
      if (turn !== this.#turn) return this.#tell(() => film.done(plan as PlaybackPlan));
      this.#plan = this.#last = plan;
      this.#moved = Date.now();
      this.#heard = Number.NaN;
      this.#landed = 0;
      clearInterval(this.#look);
      this.#look = setInterval(() => this.#watch(), LOOK_MS);
      const showing = await this.#show(plan, (what) => turn === this.#turn && this.#happened(what));
      if (turn !== this.#turn) {
        await within(showing.close(), LET_GO_MS);
        // Whoever gave it up could not stop what was not there yet.
        return this.#tell(() => film.done(plan as PlaybackPlan));
      }
      this.#showing = showing;
    } catch (e) {
      if (turn === this.#turn) await this.#giveUp(explain(e), !hopeless(e));
    }
  }

  #happened(what: Happening): void {
    if (what === 'landed') {
      this.#landed = Date.now();
      this.#jumpOn();
    } else if (what === 'ended') {
      const { at, duration } = this.#state;
      // A stream that breaks off can look like one that is over, and the title would count as watched.
      if (at > duration * 0.9 || at > duration - 30) void this.#finish();
      else void this.#giveUp('This video stopped unexpectedly');
    }
    else if (what === 'failed') void this.#giveUp('This video stopped unexpectedly');
    // A voice command, or the button of another remote.
    else if (this.#state.paused !== (what === 'paused')) this.#paused(what === 'paused');
  }
  #paused(paused: boolean): void {
    this.#moved = Date.now();
    this.#set({ paused });
    this.#wake();
  }

  /** Looks a few times a second at what the player does. */
  #watch(): void {
    const [now, showing, { duration, paused, phase }] = [Date.now(), this.#showing, this.#state];
    const time = showing?.time ?? Number.NaN;
    // A video that stays black can still name the place it was sent to, so one change is no proof that it runs.
    const step = time - this.#heard;
    const runs = step > 0 && step < 2;
    this.#heard = time;
    if (this.#target !== undefined && Number.isFinite(time)) {
      const there = time > this.#target - 2 && time < this.#target + 8;
      const settled = this.#landed > 0 && now - this.#landed > LANDED_MS;
      if ((there && (runs || paused)) || (settled && runs)) {
        this.#target = undefined;
        if (paused) this.#set({ waiting: false });
      }
    }
    if (this.#then !== undefined && (this.#target === undefined || now - this.#left > JUMP_MS)) return this.#jumpOn();
    if (runs && this.#target === undefined) {
      this.#moved = now;
      const at = Math.min(time, duration || time);
      // While keys are gathered, the bar shows where they lead.
      this.#set({ phase: 'playing', waiting: false, ...(this.#gather || this.#then !== undefined ? {} : { at }) });
      this.#offer();
      if (phase === 'opening') this.#wake();
      if (!this.#begun) {
        this.#begun = true;
        this.#reported = now;
        this.#record('start');
        if (this.#film) void this.#lookAhead(this.#film);
      } else if (now - this.#reported >= REPORT_MS) {
        this.#reported = now;
        this.#record('tick');
      }
      return;
    }
    if (paused || this.#gather) {
      this.#moved = now;
      return;
    }
    const still = now - this.#moved;
    // A file can be a moment shorter than it says. After a jump to its last second, Vega's player can stand there without a word.
    const arrived = this.#target === undefined || (this.#landed > 0 && now - this.#landed > LANDED_MS);
    if (arrived && phase === 'playing' && duration > 0 && this.#state.at > duration - 3 && still > 3000) return void this.#finish();
    if (still > PATIENCE_MS) void this.#giveUp(phase === 'opening' && !this.#begun ? 'This video does not start. Jellyfin may be busy, or this television cannot play it' : 'The video has stopped coming. Check that Jellyfin is running');
    else if (still > HICCUP_MS && !this.#state.waiting) this.#set({ waiting: true });
  }
  #offer(): void {
    const [film, { at, spot, duration, offer }] = [this.#film, this.#state];
    if (!film) return;
    const now = film.intro && at >= film.intro.start && at < film.intro.end - 1 ? 'intro' : this.#following && at >= (film.creditsAt ?? duration - 30) ? 'next' : undefined;
    if (now === offer) return;
    this.#set({ offer: now, spot: now && spot === 'bar' ? 'skip' : !now && spot === 'skip' ? 'bar' : spot });
  }

  #tell(work: () => Promise<void>): Promise<void> {
    // Jellyfin ends a conversion by itself after a minute, so one more try is enough.
    const told: Promise<void> = work().catch(() => work()).catch(() => {}).finally(() => this.#telling.delete(told));
    this.#telling.add(told);
    return told;
  }
  #record(moment: 'start' | 'tick' | 'stop'): void {
    const [film, plan, at] = [this.#film, this.#plan, this.#state.at];
    if (film && plan) void this.#tell(() => film.record(at, moment, plan));
  }
  /** Everything there is to be told has been told. */
  async settled(): Promise<void> {
    while (this.#telling.size) await Promise.all(this.#telling);
  }

  /** Takes the video off the screen. Answers the plan it had, of which Jellyfin is yet to be told. */
  async #takeOff(): Promise<PlaybackPlan | undefined> {
    this.#turn++;
    clearInterval(this.#look);
    clearTimeout(this.#gather);
    this.#gather = undefined;
    const [showing, plan] = [this.#showing, this.#plan];
    this.#showing = this.#plan = undefined;
    if (showing) this.#gone = within(showing.close(), LET_GO_MS);
    await this.#gone;
    return plan;
  }
  /** Ends it for good: the player first, then the conversion, then the place that is kept. */
  async #leave(): Promise<void> {
    const film = this.#film;
    const [at, begun] = [this.#state.at, this.#begun];
    this.#begun = false;
    const last = this.#last;
    const plan = await this.#takeOff();
    if (film && plan) void this.#tell(() => film.done(plan));
    // What never showed a picture leaves the place where it was.
    if (film && last && begun) void this.#tell(() => film.record(at, 'stop', last));
  }
  #fail(problem: string, mayRetry: boolean, retry: () => void): void {
    clearTimeout(this.#hide);
    this.#retry = retry;
    this.#set({ phase: 'failed', problem, mayRetry, waiting: false, controls: false, menu: undefined, offer: undefined, spot: mayRetry ? 'yes' : 'no' });
  }
  async #giveUp(problem: string, mayRetry = true): Promise<void> {
    const at = this.#state.at;
    // First, so that a second mishap on the way out is not told as another.
    this.#fail(problem, mayRetry, () => void this.#load(at));
    await this.#leave();
  }
  /** Back, or the app leaves the screen. */
  async close(): Promise<void> {
    if (this.#closed) return;
    clearTimeout(this.#hide);
    clearTimeout(this.#count);
    await this.#leave();
    this.#set({ phase: 'closed', controls: false, menu: undefined });
  }

  async #finish(): Promise<void> {
    const film = this.#film;
    if (!film || this.#state.phase === 'ended') return;
    clearTimeout(this.#hide);
    this.#set({ phase: 'ended', at: film.duration, controls: false, menu: undefined, offer: undefined, waiting: false, spot: 'yes', next: this.#following, alike: !film.channel && !film.next, seconds: undefined });
    await this.#leave();
    const turn = this.#turn;
    // A channel that could not say what follows may be able to now.
    if (film.channel && !this.#following) await this.#lookAhead(film);
    const next = this.#following ?? (film.channel ? undefined : await film.after().catch(() => undefined));
    if (turn !== this.#turn || this.#closed) return;
    if (!next) return this.close();
    this.#set({ next, seconds: COUNTDOWN });
    this.#tick();
  }
  #tick(): void {
    this.#count = setTimeout(() => {
      const { seconds, phase } = this.#state;
      if (phase !== 'ended' || seconds === undefined) return;
      if (seconds <= 1) return this.#goOn();
      this.#set({ seconds: seconds - 1 });
      this.#tick();
    }, 1000);
  }
  #goOn(): void {
    clearTimeout(this.#count);
    const next = this.#state.next ?? this.#following;
    if (!next) return;
    const on = this.#film?.channel && this.#ahead[0]?.on;
    if (on) this.#ahead = this.#ahead.slice(1);
    void this.#leave().then(() => this.start(next.id, false, on));
  }

  #wake(): void {
    clearTimeout(this.#hide);
    if (this.#state.phase !== 'playing') return;
    if (!this.#state.controls) this.#set({ controls: true });
    this.#hide = setTimeout(() => {
      const { paused, menu, spot, offer } = this.#state;
      if (!paused && !menu) this.#set({ controls: false, spot: offer && spot !== 'skip' ? 'skip' : offer ? spot : 'bar' });
    }, HIDE_MS);
  }
  #toggle(): void {
    const { paused } = this.#state;
    if (paused) this.#showing?.play();
    else this.#showing?.pause();
    this.#paused(!paused);
  }
  #move(by: number): void {
    // Held down, it goes faster.
    this.#held++;
    this.#aim(this.#state.at + by * (this.#held > 16 ? 6 : this.#held > 6 ? 3 : 1));
  }
  #aim(to: number): void {
    const { duration } = this.#state;
    const at = Math.max(0, Math.min(to, Math.max(0, duration - 1)));
    this.#set({ at });
    clearTimeout(this.#gather);
    this.#gather = setTimeout(() => {
      this.#gather = undefined;
      this.#moved = Date.now();
      this.#set({ waiting: true });
      this.#offer();
      this.#then = at;
      if (this.#target === undefined || this.#landed > 0) this.#jumpOn();
    }, GATHER_MS);
  }
  /**
   * Vega's player makes every jump it is told to, one after the other, and each can take seconds. Presses in a row would
   * pile up until the television ends the app, so it gets one at a time, and then only the newest.
   */
  #jumpOn(): void {
    const at = this.#then;
    this.#then = undefined;
    if (at === undefined || at === this.#target) return;
    this.#target = at;
    this.#landed = 0;
    this.#left = this.#moved = Date.now();
    this.#showing?.jump(at);
  }

  /** The key was let go. */
  released(): void {
    this.#held = 0;
    if (this.#leaving) void this.close();
  }
  key(key: Key): void {
    const { phase, menu } = this.#state;
    if (phase === 'failed' || phase === 'ended') return this.#answer(key);
    if (phase !== 'playing') return;
    if (menu) return this.#inMenu(menu, key);
    const hidden = !this.#state.controls;
    this.#wake();
    const { spot, offer, buttons } = this.#state;
    if (key === 'play') this.#toggle();
    else if (key === 'back' || key === 'ahead') this.#move(key === 'back' ? -LEAP : LEAP);
    else if (key === 'left' || key === 'right') {
      const place = buttons.indexOf(spot as 'tracks');
      if (place < 0) this.#move(key === 'left' ? -STEP : STEP);
      else this.#set({ spot: buttons[Math.max(0, Math.min(buttons.length - 1, place + (key === 'left' ? -1 : 1)))] ?? spot });
    } else if (key === 'up' || key === 'down') {
      // The first press only brings the controls.
      if (hidden) return;
      const order: Spot[] = [...(offer ? ['skip' as const] : []), 'bar', ...(buttons[0] ? [buttons[0]] : [])];
      const place = Math.max(0, order.indexOf(buttons.includes(spot as 'tracks') ? (buttons[0] as Spot) : spot));
      this.#set({ spot: order[Math.max(0, Math.min(order.length - 1, place + (key === 'up' ? -1 : 1)))] ?? 'bar' });
    } else if (spot === 'bar') this.#toggle();
    else if (spot === 'tracks') this.#openMenu();
    else if (spot === 'next' || offer === 'next') this.#goOn();
    else if (this.#film?.intro) this.#aim(this.#film.intro.end);
  }
  /** The two buttons of the last screen, or of one with a problem. */
  #answer(key: Key): void {
    const { phase, spot, mayRetry, next, seconds } = this.#state;
    const both = phase === 'failed' ? mayRetry : !!next;
    if (key === 'left' || key === 'right') return both ? this.#set({ spot: key === 'left' ? 'yes' : 'no' }) : undefined;
    if (key === 'play' && both) return phase === 'failed' ? this.#retry() : this.#goOn();
    if (key !== 'select') return;
    if (spot === 'yes' && both) return phase === 'failed' ? this.#retry() : this.#goOn();
    if (spot !== 'no') return;
    // Said once, it stays here. Said again, it leaves.
    if (phase === 'ended' && seconds !== undefined) {
      clearTimeout(this.#count);
      this.#set({ seconds: undefined });
    } else this.#leaving = true;
  }
  /** The remote's Back. False when there was something smaller to close than the player. */
  back(): boolean {
    if (!this.#state.menu) return true;
    this.#set({ menu: undefined });
    this.#wake();
    return false;
  }

  #openMenu(): void {
    const film = this.#film;
    if (!film) return;
    const sound = this.#choice.sound ?? this.#plan?.audioIndex;
    const list = (tracks: Track[], chosen: number | null | undefined) => tracks.map((t) => ({ ...t, chosen: t.index === chosen }));
    const columns: Menu['columns'] = [
      ...(film.sounds.length ? [{ title: 'Sound', tracks: list(film.sounds, sound) }] : []),
      ...(film.subtitles.length ? [{ title: 'Subtitles', tracks: [{ index: null, label: 'Off', chosen: this.#choice.subtitle === null }, ...list(film.subtitles, this.#choice.subtitle)] }] : []),
    ];
    this.#set({ menu: { columns, column: 0, at: columns.map((c) => Math.max(0, c.tracks.findIndex((t) => t.chosen))) } });
  }
  #inMenu(menu: Menu, key: Key): void {
    const { columns, column, at } = menu;
    const tracks = columns[column]?.tracks ?? [];
    const place = at[column] ?? 0;
    if (key === 'left' || key === 'right') this.#set({ menu: { ...menu, column: Math.max(0, Math.min(columns.length - 1, column + (key === 'left' ? -1 : 1))) } });
    else if (key === 'up' || key === 'down') this.#set({ menu: { ...menu, at: at.map((n, i) => (i === column ? Math.max(0, Math.min(tracks.length - 1, place + (key === 'up' ? -1 : 1))) : n)) } });
    else if (key === 'play') this.#toggle();
    else if (key === 'select') {
      const track = tracks[place];
      this.back();
      if (!track || track.chosen) return;
      if (columns[column]?.title === 'Sound') this.#choice = { ...this.#choice, sound: track.index ?? undefined };
      else this.#choice = { ...this.#choice, subtitle: track.index };
      void this.#again();
    }
  }
  /** The same place once more, with other tracks. */
  async #again(): Promise<void> {
    const at = this.#state.at;
    const film = this.#film;
    this.#set({ phase: 'opening', waiting: true });
    const taken = this.#takeOff();
    const turn = this.#turn;
    const before = await taken;
    if (turn === this.#turn) await this.#load(at, before);
    else if (film && before) void this.#tell(() => film.done(before));
  }
}
