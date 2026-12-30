import type { Mine } from '@jellymind/contracts';
import type { Found, Home, PlanAnswer, Reading } from '@jellymind/core';
import { randomFrom, type LargeLibrary, type MockUser } from '@jellymind/jellyfin-mock';
import { onlyLoopback } from './loopback.ts';
import { Busy, Failed, SEARCH, TooLate, type Recorder } from './figures.ts';

const TIMEOUT_MS = 60_000;
const PHRASES = ['a machine that dreams', 'a lighthouse nobody wants', 'rivals who have to cook together', 'a letter that arrives too late', 'an old boxer and his student', 'a village where time stands still', 'smuggling books through a siege', 'a dog that leads everyone astray', 'a house with something in the cellar', 'four friends rob a bank'];
const MOODS = ['slow and a little sad', 'warm, for a rainy evening', 'tense but not cruel', 'odd and funny', 'big and loud'];
/** What a viewer does, and how often against the others. Questions also search plainly at once, as the app does. */
const MIX = { search: 32, question: 10, home: 8, similar: 16, channels: 8, guide: 6, rate: 9, later: 5, noLater: 3, place: 2, share: 1 };
type Act = keyof typeof MIX;
const ACTS = Object.keys(MIX) as Act[];
const ALL = ACTS.reduce((n, a) => n + MIX[a], 0);

/** One person with an app, signed in to the mock as themselves. The same seed does the same things in the same order. */
export class Viewer {
  #server: string;
  readonly #user: MockUser;
  readonly #library: LargeLibrary;
  readonly #next: () => number;
  /** Movies and shows this viewer may see, and everything they may see. */
  readonly #open: string[];
  readonly #visible: ReadonlySet<string>;
  readonly #taste: unknown;
  readonly #ratings = new Map<string, number>();
  readonly #later = new Set<string>();
  /** Nobody can say whether these were saved: the answer never came. */
  readonly #unsure = new Set<string>();
  #token = '';
  #version = '';
  #rank = 0;
  recorder: Recorder;

  constructor(server: string, user: MockUser, library: LargeLibrary, seed: number, recorder: Recorder) {
    this.#server = onlyLoopback(server);
    this.#user = user;
    this.#library = library;
    this.#next = randomFrom(seed);
    this.recorder = recorder;
    const visible = library.titles.filter((t) => !user.hidden.has(t.Id));
    this.#visible = new Set(visible.map((t) => t.Id));
    this.#open = visible.filter((t) => t.Type !== 'Episode').map((t) => t.Id);
    const liked = Array.from({ length: 10 + Math.floor(this.#next() * 50) }, () => ({ id: this.#pick(this.#open), weight: 0.2 + this.#next() * 3 }));
    const disliked = Array.from({ length: 3 }, () => ({ id: this.#pick(this.#open), weight: 0.6 }));
    this.#taste = { liked, disliked, exclude: [...liked, ...disliked].map((l) => l.id), seeds: liked.slice(0, 8).map((l) => l.id) };
  }
  #pick = <T>(all: readonly T[]): T => all[Math.floor(this.#next() * all.length)] as T;

  /** The server came back at another address. */
  moveTo(server: string): void {
    this.#server = onlyLoopback(server);
  }
  async signIn(jellyfin: string): Promise<this> {
    const r = await fetch(`${onlyLoopback(jellyfin)}/Users/AuthenticateByName`, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: this.#user.username, Pw: this.#user.password }),
    });
    if (!r.ok) throw new Error(`The mock Jellyfin does not know ${this.#user.username}`);
    this.#token = ((await r.json()) as { AccessToken: string }).AccessToken;
    return this;
  }

  /** As the app asks. Nothing is counted by kind here: see `Recorder.time`. */
  async ask<T>(route: string, body?: unknown): Promise<T> {
    this.recorder.requests++;
    const from = performance.now();
    let response: Response;
    let reply: { ok?: T; problem?: string };
    try {
      response = await fetch(`${this.#server}/v1/${route}`, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      reply = (await response.json()) as typeof reply;
    } catch (e) {
      if (this.recorder.closedAt !== undefined && from > this.recorder.closedAt) throw new TooLate('the server had stopped', { cause: e });
      const { name, message, cause } = e as Error & { cause?: { code?: string } };
      throw new Failed(name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} s` : (cause?.code ?? message), { cause: e });
    }
    if (response.status === 503) throw new Busy(reply.problem);
    if (response.status !== 200) throw new Failed(`${response.status} ${reply.problem ?? ''}`);
    return reply.ok as T;
  }
  #check(ids: readonly string[]): void {
    this.recorder.forbidden += ids.filter((id) => !this.#visible.has(id)).length;
  }

  #words(): string {
    const kind = this.#next();
    const wanted = this.#pick(this.#open);
    const title = this.#library.titles.find((t) => t.Id === wanted)?.Name ?? '';
    if (kind < 0.3) return title;
    if (kind < 0.4) return title.slice(0, Math.max(4, Math.floor(title.length / 2)));
    if (kind < 0.55) return this.#pick(this.#library.people);
    if (kind < 0.8) return `${this.#pick(this.#library.genres).toLowerCase()} from the ${this.#pick(['80s', '90s', '2000s', '2010s'])}`;
    return this.#pick(PHRASES);
  }
  async search(text = this.#words()): Promise<void> {
    await this.recorder.time(SEARCH, async () => {
      const { plan } = await this.ask<Reading>('read', { text, lists: [] });
      await this.#find(plan);
    });
  }
  async #find(plan: unknown): Promise<void> {
    const found = await this.ask<PlanAnswer>('find', { plan });
    this.#check([...found.titles, ...found.episodes, ...(found.reference ? [found.reference] : [])].map((f) => f.id));
    const { semanticQuery, lexicalQuery } = plan as Reading['plan'];
    if (!found.meaning && (semanticQuery || lexicalQuery)) this.recorder.wordsOnly++;
  }
  /** Answers whether the language model did. */
  async question(alsoSearch = true): Promise<boolean> {
    const text = `something ${this.#pick(MOODS)}, about ${this.#pick(PHRASES)}, that we could watch with my parents ${Math.floor(this.#next() * 1000)}`;
    const [plan] = await Promise.all([
      this.recorder.time('question to the language model', () => this.ask<unknown>('plan', { text, lists: [] })), alsoSearch ? this.search(text) : undefined,
    ]);
    if (plan === null) this.recorder.unanswered++;
    if (plan && alsoSearch) await this.recorder.time('search with its answer', () => this.#find(plan));
    return Boolean(plan);
  }
  async open(): Promise<void> {
    await this.recorder.time('first request after signing in', () => this.ask('status'));
    await this.#mine();
    await this.#home();
  }
  async #home(): Promise<void> {
    await this.recorder.time('Home', async () => {
      const home = await this.ask<Home | null>('home', this.#taste);
      if (home) this.#check([...home.picks.map((p) => p.id), ...home.because.flatMap((b) => b.items), ...home.themes.flatMap((t) => t.items)]);
    });
  }
  async #mine(): Promise<void> {
    await this.recorder.time('own data and channels', async () => {
      const mine = await this.ask<Mine | null>(`mine?${new URLSearchParams({ known: this.#version })}`);
      // What this person did in an earlier step.
      if (mine && !this.#version) this.#remember(mine);
      this.#version = mine?.version ?? this.#version;
      this.#check(mine?.channels.flatMap((c) => c.channel.items ?? []) ?? []);
    });
  }
  /** Rows are written as the app does, and remembered once the server says they are saved. */
  async #save(kind: string, id: string, route: string, body: unknown, then: () => void): Promise<void> {
    const saved = await this.recorder.time(kind, async () => {
      await this.ask(route, body);
      return true;
    });
    if (saved) then();
    else this.#unsure.add(id);
  }

  readonly #acts: Record<Act, () => Promise<unknown>> = {
    search: () => this.search(),
    question: () => this.question(),
    home: () => this.#home(),
    similar: () => this.recorder.time('similar titles', async () => this.#check((await this.ask<Found[]>(`similar?id=${this.#pick(this.#open)}&limit=14`)).map((f) => f.id))),
    channels: () => this.#mine(),
    // What the app needs to work out a channel of titles that are alike.
    guide: () => this.recorder.time('titles for a channel', async () => {
      const [alike] = await Promise.all([this.ask<{ id: string }[] | null>(`standouts?id=${this.#pick(this.#open)}&atLeast=2`), this.ask('genres')]);
      this.#check(alike?.map((a) => a.id) ?? []);
    }),
    rate: () => {
      const [id, stars] = [this.#pick(this.#open), 1 + Math.floor(this.#next() * 5)];
      return this.#save('rating', id, 'mine/put', { rows: [{ kind: 'rating', id, value: { stars } }] }, () => this.#ratings.set(id, stars));
    },
    later: () => {
      const id = this.#pick(this.#open);
      return this.#save('Watch later: add', id, 'mine/put', { rows: [{ kind: 'later', id, value: { rank: ++this.#rank } }] }, () => this.#later.add(id));
    },
    noLater: () => {
      const id = [...this.#later][0] ?? this.#pick(this.#open);
      return this.#save('Watch later: remove', id, 'mine/remove', { kind: 'later', ids: [id] }, () => this.#later.delete(id));
    },
    place: () => {
      const id = this.#pick(this.#open);
      return this.recorder.time('place on a channel', () => this.ask('mine/put', { rows: [{ kind: 'place', id: 'now', value: { round: 0, done: [id], now: id, episodes: {} } }] }));
    },
    share: () => this.recorder.time('shared channel', () => this.ask('channels/save', {
      channel: { title: `Channel ${Math.floor(this.#next() * 1e6)}`, seed: Math.floor(this.#next() * 1000), items: Array.from({ length: 5 }, () => this.#pick(this.#open)) }, shared: true,
    })),
  };
  async act(): Promise<void> {
    let at = this.#next() * ALL;
    await this.#acts[ACTS.find((a) => (at -= MIX[a]) < 0) ?? 'search']();
  }
  /** Between half and one and a half times the mean, for one that is not waiting for anything. */
  thinkFor = (mean: number): number => mean * (0.5 + this.#next());

  #kept(mine: Mine) {
    return {
      stars: new Map(mine.rows.flatMap((r) => (r.kind === 'rating' ? [[r.id, r.value.stars] as const] : []))),
      later: new Set(mine.rows.flatMap((r) => (r.kind === 'later' ? [r.id] : []))),
    };
  }
  #remember(mine: Mine): void {
    const { stars, later } = this.#kept(mine);
    for (const [id, n] of stars) this.#ratings.set(id, n);
    for (const id of later) this.#later.add(id);
  }
  /** Whether everything the server confirmed is there, and nothing that was taken away. */
  async verify(): Promise<void> {
    const mine = await this.recorder.time('own data and channels', () => this.ask<Mine>('mine'));
    if (!mine) return;
    const { stars, later } = this.#kept(mine);
    for (const [id, n] of this.#ratings) if (stars.get(id) !== n && !this.#unsure.has(id)) this.recorder.lost++;
    for (const id of new Set([...later, ...this.#later])) if (later.has(id) !== this.#later.has(id) && !this.#unsure.has(id)) this.recorder.lost++;
  }
}
