import { AiError, BUILT_IN_MODELS, embedQueries, Gate, isBusy, refused, type AiProvider, type Asks, type Embedder, type Hearing, type Kind, type QueueStatus, type Resource } from '@jellymind/ai';
import type { Filter, Hit, IndexItem, ItemType, Look, SearchStore } from '@jellymind/store';
import type { Found, PlanAnswer, Reading, SearchAnswer, Why } from '@jellymind/app-logic';
import type { QueryPlan } from '@jellymind/contracts';
import { keyOf, matchGenres, withMatched, type Matched } from './genres.ts';
import { correct } from './hearing.ts';
import { planPrompt, readPrompt, type Vocabulary } from './prompt.ts';
import { recommend, type Recommendations, type Taste } from './recommend.ts';
import { avoidedText, closest, scoresOf, spared, steered, unwanted, type Scores } from './steer.ts';
import { TitleIndex, toStored } from './text.ts';
import { findThemes, nameTheme, type Theme, type ThemeState } from './themes.ts';
import { between, diversify, dot, standardised } from './vectors.ts';

export interface CoreOptions {
  store: SearchStore;
  /** Best first. None means full text only. */
  embedders: readonly Embedder[];
  llm?: AiProvider | undefined;
  recogniser?: Hearing | undefined;
  /** What every request to a model waits at. Without one Core makes its own, on this store. */
  gate?: Gate | undefined;
  wordsWeight?: number;
  /** Another process may be filling the index. This one only answers, until `lead` is called. */
  follows?: boolean | undefined;
  onStatus?: (status: IndexStatus) => void;
  /** Themes were found again or got better names. */
  onThemes?: () => void;
}
/** What the home page needs beyond the viewer's own Jellyfin rows. */
export interface Home extends Recommendations {
  because: { seed: string; items: string[] }[];
  themes: Theme[];
}
export interface IndexStatus {
  items: number;
  /** In order of preference. */
  embedders: { name: string; done: number; working: boolean }[];
  llm: boolean;
  /** Speech can be turned into text. */
  hears: boolean;
  /** Movies and series are covered, so meaning, similar titles and recommendations work. */
  usable: boolean;
  /** Genres JellyMind added. A different number means there is something new to read. */
  matched: number;
  /** Titles the language model has matched to genres. Missing without one. */
  sorted?: { done: number; total: number } | undefined;
  /** The queue in front of each model in use. */
  queues?: QueueStatus[];
}

/**
 * How much full text counts next to meaning. Set by `pnpm eval`: more than this pushes the right
 * answer to a description down the list; names and titles are handled by their own steps.
 */
export const WORDS_WEIGHT = 0.05;
const RANK = 60;
/** Things to avoid in one question. Each is a search of its own. */
const MOST_AVOIDED = 5;
/** The ids one viewer may see. Undefined when the whole index is theirs. */
export type Visible = ReadonlySet<string> | undefined;
const TITLES: ItemType[] = ['Movie', 'Series'];
const BATCH = 8;
/** Titles that another process changed are read this many at a time. */
const PAGE = 1000;
/** Which titles are sorted is one large value that changes with every title. Whoever only follows reads it this often at most. */
const GENRES_MS = 15_000;
const RETRY_MS = 30_000;
/** The queues change with every request. Nobody needs to hear of each. */
const REPORT_MS = 1000;
/** Home comes without themes when the library is still being grouped after this, or with the earlier ones after less. */
const groupingWait = (earlier: unknown): number => (earlier ? 500 : 3000);
/** Work nobody waits for stays off the language model this long after somebody asked it something. */
const QUIET_MS = 60_000;

/** Everything JellyMind knows about the library as a whole. Holds nothing about any viewer. */
export class Core {
  readonly #store: SearchStore;
  readonly #embedders: readonly Embedder[];
  readonly llm: AiProvider | undefined;
  readonly #recogniser: Hearing | undefined;
  readonly #gate: Gate;
  #reporting: NodeJS.Timeout | undefined;
  readonly #wordsWeight: number;
  readonly #onStatus: ((status: IndexStatus) => void) | undefined;
  #items = new Map<string, IndexItem>();
  #names: TitleIndex | undefined;
  #people: Map<string, string> | undefined;
  #genres: string[] | undefined;
  #hashes = new Map<string, string>();
  #done = new Map<string, number>();
  #working = new Map<string, Promise<void>>();
  /** Vectors of movies and series, kept while they do not change. */
  #vectors: { key: string; map: Promise<Map<string, number[]>> } | undefined;
  #themes: ThemeState | undefined;
  #grouping: Promise<void> | undefined;
  #groupingFrom = 0;
  #naming: Promise<void> | undefined;
  /** Themes the model could not name, not to be asked again until the next start. */
  readonly #tried = new Set<string>();
  readonly #onThemes: (() => void) | undefined;
  #matched = new Map<string, Matched>();
  #sorting: Promise<void> | undefined;
  /** The background question in progress, which a viewer's question cuts off. */
  #aside: AbortController | undefined;
  #quietUntil = 0;
  readonly #stop = new AbortController();
  /** Whether this process fills the index. */
  #leads: boolean;
  /** Ends what is done for the index, when this process closes or another one takes over. */
  #work = new AbortController();
  /** What was read of each part, for one that follows. Undefined when all of it has to be read again. */
  #seen: Look['versions'] | undefined;
  #genresAt = 0;

  private constructor(o: CoreOptions) {
    this.#store = o.store;
    this.#embedders = o.embedders;
    this.llm = o.llm;
    this.#recogniser = o.recogniser;
    this.#gate = o.gate ?? new Gate({ places: o.store.places, state: o.store });
    this.#wordsWeight = o.wordsWeight ?? WORDS_WEIGHT;
    this.#onStatus = o.onStatus;
    this.#onThemes = o.onThemes;
    this.#leads = !o.follows;
  }

  static async open(options: CoreOptions): Promise<Core> {
    const core = new Core(options);
    if (core.#leads) await core.#store.keepOnly(core.#embedders.map((e) => e.fingerprint));
    if (!options.follows) await core.#load();
    core.#gate.onChange = () => {
      if (!core.#stop.signal.aborted) core.#reporting ??= setTimeout(() => {
        core.#reporting = undefined;
        core.#report();
      }, REPORT_MS);
    };
    core.#gate.know([...(core.llm ? [placeOf(core.llm)] : []), ...core.#embedders.map(placeOf), ...(core.#recogniser?.resources ?? [])]);
    return core;
  }
  /** Everything there is in the index. What was known before counts until all of it is read. */
  async #load(): Promise<void> {
    const store = this.#store;
    const hashes = await store.hashes();
    const items = new Map((await store.all()).map((i) => [i.id, i]));
    const [themes, matched] = [await this.#keptThemes(), await this.#keptGenres()];
    for (const e of this.#embedders) this.#done.set(e.fingerprint, (await store.coverage(e.fingerprint)).done);
    [this.#hashes, this.#items, this.#themes, this.#matched] = [hashes, items, themes, matched];
    this.#names = this.#people = this.#genres = this.#vectors = undefined;
  }
  async #keptThemes(): Promise<ThemeState | undefined> {
    return (JSON.parse((await this.#store.getState('themes')) ?? 'null') as ThemeState | null) ?? undefined;
  }
  async #keptGenres(): Promise<Map<string, Matched>> {
    return new Map(Object.entries(JSON.parse((await this.#store.getState('genres')) ?? '{}') as Record<string, Matched>));
  }

  // ---- Several processes on one index ----

  /** From here on this process fills the index. What the one before it left is read first. */
  async lead(): Promise<void> {
    await this.#load();
    await this.#store.keepOnly(this.#embedders.map((e) => e.fingerprint));
    // The vectors were counted before some were dropped.
    for (const e of this.#embedders) this.#done.set(e.fingerprint, (await this.#store.coverage(e.fingerprint)).done);
    this.#work = new AbortController();
    this.#leads = true;
  }
  /** Another process does it now, or will. Resolves once nothing of this one is under way any more. */
  async follow(): Promise<void> {
    this.#leads = false;
    this.#work.abort();
    await this.#idle();
    // Something may have been noted here that the index then refused.
    this.#seen = undefined;
  }
  /** For one that follows: reads what changed since the last time. Answers whether titles did. */
  async catchUp({ versions }: Look): Promise<boolean> {
    const { shared } = this.#store;
    if (this.#leads || !shared) return false;
    const { signal } = this.#stop;
    const seen = this.#seen;
    // The numbers were read before what they stand for. So something may be read twice, and nothing is missed.
    if (!seen) {
      await this.#load();
      this.#genresAt = performance.now();
      this.#seen = versions;
      this.#report();
      return true;
    }
    const now = { ...seen };
    // With several numbers a part that fails is read again, and those before it are not.
    const done = (part: keyof typeof now) => {
      now[part] = versions[part];
      this.#seen = { ...now };
    };
    const titles = seen.items !== versions.items;
    if (titles) {
      const hashes = await this.#store.hashes();
      const changed = [...hashes].flatMap(([id, hash]) => (this.#hashes.get(id) === hash ? [] : [id]));
      const read = [];
      for (let i = 0; i < changed.length && !signal.aborted; i += PAGE) read.push(...(await shared.items(changed.slice(i, i + PAGE))));
      const gone = [...this.#items.keys()].filter((id) => !hashes.has(id));
      const vectors = await this.#vectors?.map.catch(() => undefined);
      for (const id of gone) for (const map of [this.#items, this.#hashes, this.#matched, vectors]) map?.delete(id);
      for (const { item, hash } of read) {
        this.#items.set(item.id, item);
        this.#hashes.set(item.id, hash);
      }
      this.#names = this.#people = this.#genres = undefined;
      done('items');
    }
    if (titles || seen.vectors !== versions.vectors) {
      for (const e of this.#embedders) this.#done.set(e.fingerprint, (await this.#store.coverage(e.fingerprint)).done);
      const kept = this.#vectors;
      if (kept && seen.vectors !== versions.vectors) await this.#learned(kept.key, await shared.vectorsSince(kept.key, TITLES, seen.vectors));
      done('vectors');
    }
    if (seen.themes !== versions.themes) {
      this.#themes = await this.#keptThemes();
      done('themes');
      this.#onThemes?.();
    }
    if (seen.genres !== versions.genres && performance.now() - this.#genresAt > GENRES_MS) {
      this.#genresAt = performance.now();
      this.#matched = await this.#keptGenres();
      done('genres');
    }
    this.#report();
    return titles;
  }
  async #idle(): Promise<void> {
    await Promise.allSettled([...this.#working.values(), this.#grouping, this.#naming, this.#sorting]);
  }
  /** Themes are found when somebody opens Home. Where viewers are answered by other processes, nobody ever does that here. */
  #groupForOthers(): void {
    if (this.#store.shared && this.#leads) void this.themes().catch(() => {});
  }

  /** Before closing: questions still waiting for their turn go on without the language model, so that nobody is cut off. */
  hurry(): void {
    this.#gate.hurry();
  }
  async close(): Promise<void> {
    this.#stop.abort();
    this.#work.abort();
    clearTimeout(this.#reporting);
    await this.#gate.close();
    await this.#idle();
    await this.#store.close();
  }

  // ---- Asking a model, when it is its turn ----

  #llmFor(kind: Kind, viewer?: string): Asks | undefined {
    const { llm } = this;
    return llm && { chatJson: (request) => this.#gate.run(placeOf(llm), { kind, viewer, signal: request.signal }, (seen) => llm.chatJson({ ...request, seen })) };
  }
  #embedderFor(e: Embedder, kind: Kind, viewer?: string): Embedder {
    return { fingerprint: e.fingerprint, embed: (texts, of, signal) => this.#gate.run(placeOf(e), { kind, viewer, signal }, (seen) => e.embed(texts, of, signal, seen)) };
  }

  get store(): SearchStore {
    return this.#store;
  }
  get items(): ReadonlyMap<string, IndexItem> {
    return this.#items;
  }
  get titles(): TitleIndex {
    return (this.#names ??= new TitleIndex([...this.#items.values()].filter((i) => i.type !== 'Episode')));
  }
  get people(): ReadonlyMap<string, string> {
    return (this.#people ??= new Map([...this.#items.values()].flatMap((i) => i.people).map((p) => [p.toLowerCase(), p])));
  }

  status(): IndexStatus {
    const titles = this.llm ? this.#titlesOnly() : [];
    return {
      matched: [...this.#items.values()].reduce((n, i) => n + (i.matched?.length ?? 0), 0),
      ...(this.llm ? { sorted: { done: titles.filter((i) => this.#isSorted(i)).length, total: titles.length } } : {}),
      items: this.#items.size, llm: this.llm !== undefined, hears: this.#recogniser !== undefined, usable: this.#ready().length > 0,
      embedders: this.#embedders.map((e) => ({
        name: e.fingerprint, done: this.#done.get(e.fingerprint) ?? 0,
        // Another process does it, so all that is known here is whether something is left.
        working: this.#leads ? this.#working.has(e.fingerprint) : (this.#done.get(e.fingerprint) ?? 0) < this.#items.size,
      })),
      queues: this.#gate.status(),
    };
  }
  #report(): void {
    if (!this.#stop.signal.aborted) this.#onStatus?.(this.status());
  }

  // ---- Filling the index ----

  /** Stores what is new or different. Follow the last batch with `settle`. */
  async put(items: readonly IndexItem[]): Promise<number> {
    const changed = items.map((i) => toStored(withMatched(i, this.#matched.get(i.id)))).filter((r) => this.#hashes.get(r.item.id) !== r.hash);
    if (!changed.length) return 0;
    await this.#store.upsert(changed);
    for (const r of changed) {
      this.#items.set(r.item.id, r.item);
      this.#hashes.set(r.item.id, r.hash);
    }
    this.#names = this.#people = this.#genres = undefined;
    return changed.length;
  }

  /** `ids` is everything in the library now; anything else is removed. */
  async settle(ids: readonly string[]): Promise<void> {
    const keep = new Set(ids);
    const gone = [...this.#items.keys()].filter((id) => !keep.has(id));
    await this.#store.remove(gone);
    for (const id of gone) {
      this.#items.delete(id);
      this.#hashes.delete(id);
      this.#matched.delete(id);
    }
    if (gone.length) this.#names = this.#people = this.#genres = undefined;
    await this.#store.finish();
    this.#vectors = undefined;
    this.#report();
    this.#embedAll();
    this.#groupForOthers();
    this.#sorting ??= this.#sort().catch(() => {}).finally(() => (this.#sorting = undefined));
  }

  /** Runs in the background and picks up where it stopped. */
  #embedAll(): void {
    for (const e of this.#embedders) {
      if (this.#working.has(e.fingerprint)) continue;
      const run = this.#embed(e).catch(() => {}).finally(() => {
        this.#working.delete(e.fingerprint);
        this.#report();
      });
      this.#working.set(e.fingerprint, run);
    }
  }
  async #embed(e: Embedder): Promise<void> {
    const { signal } = this.#work;
    const model = this.#embedderFor(e, 'documents');
    while (!signal.aborted) {
      const todo = await this.#store.missing(e.fingerprint, BATCH);
      const { done } = await this.#store.coverage(e.fingerprint);
      this.#done.set(e.fingerprint, done);
      this.#report();
      // Before anyone opens Home, since it can take a while.
      if (!this.#themes && this.#ready()[0] === e) void this.titleVectors().then((v) => v && this.#regroup(v.fingerprint, v.map), () => {});
      if (!todo.length) return this.#groupForOthers();
      try {
        const texts = todo.map((t) => t.text);
        const vectors: number[][] = [];
        // On this machine a viewer waits for one text at most, and not for all of them.
        if (placeOf(e).at === 'here') for (const t of texts) vectors.push(...(await model.embed([t], 'document', signal)));
        else vectors.push(...(await model.embed(texts, 'document', signal)));
        await this.#store.putVectors(e.fingerprint, todo.map((t, i) => ({ ...t, vector: vectors[i] ?? [] })));
        await this.#learned(e.fingerprint, new Map(todo.map((t, i) => [t.id, vectors[i] ?? []])));
      } catch {
        // Closing ends the request too, and the signal does not come a second time.
        if (signal.aborted) return;
        // The AI server may be off for a while. The next embedder keeps searches working meanwhile.
        await new Promise<void>((done_) => {
          const timer = setTimeout(done_, RETRY_MS);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            done_();
          }, { once: true });
        });
      }
    }
  }
  /** Adds to the vectors that are kept. Reading all of them again after every few episodes would hold everybody up. */
  async #learned(fingerprint: string, vectors: ReadonlyMap<string, number[]>): Promise<void> {
    const kept = this.#vectors;
    if (kept?.key !== fingerprint) return;
    const map = await kept.map.catch(() => undefined);
    if (!map) this.#vectors = undefined;
    else for (const [id, v] of vectors) if (TITLES.includes(this.#items.get(id)?.type ?? 'Episode')) map.set(id, v);
  }
  #titlesOnly(): IndexItem[] {
    return [...this.#items.values()].filter((i) => i.type !== 'Episode');
  }
  #isSorted(i: IndexItem): boolean {
    return this.#matched.get(i.id)?.key === keyOf(i);
  }
  #wait(ms: number): Promise<void> {
    const { signal } = this.#work;
    return new Promise((done) => {
      if (signal.aborted) return done();
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', end);
        done();
      };
      const timer = setTimeout(end, ms);
      signal.addEventListener('abort', end);
    });
  }
  /** Asks the language model about each title once, one at a time, and picks up where it stopped. */
  async #sort(): Promise<void> {
    const { signal } = this.#work;
    const skip = new Set<string>();
    const failed = new Set<string>();
    let unfinished = 0;
    const llm = this.#llmFor('genres');
    if (!llm) return;
    while (!signal.aborted) {
      const quiet = this.#quietUntil - Date.now();
      if (quiet > 0) {
        await this.#wait(quiet);
        continue;
      }
      const item = this.#titlesOnly().find((i) => !this.#isSorted(i) && !skip.has(i.id));
      if (!item) break;
      this.#aside = new AbortController();
      try {
        const genres = await matchGenres(item, llm, AbortSignal.any([signal, this.#aside.signal]));
        // It may have changed or gone while the model was thinking.
        if (this.#items.get(item.id) !== item) continue;
        this.#matched.set(item.id, { key: keyOf(item), genres });
        await this.#store.setState('genres', JSON.stringify(Object.fromEntries(this.#matched)));
        if (genres.length) {
          await this.put([item]);
          unfinished++;
        }
        this.#report();
      } catch (e) {
        if (this.#aside.signal.aborted) continue;
        // A full server says nothing about the title.
        if (isBusy(e) || refused(e)) {
          await this.#wait(RETRY_MS);
          continue;
        }
        // The server may be off for a while. A title that fails twice waits until the library is read again.
        const again = (e as { kind?: string }).kind !== 'bad-reply' && !failed.has(item.id);
        (again ? failed : skip).add(item.id);
        if ((e as { kind?: string }).kind !== 'bad-reply') await this.#wait(RETRY_MS);
      }
    }
    if (unfinished && !signal.aborted) await this.#store.finish();
  }
  /** Genres added to titles the viewer may see. */
  genres(visible?: Visible): Record<string, string[]> {
    return Object.fromEntries(this.#titlesOnly().flatMap((i) => (i.matched?.length && (visible?.has(i.id) ?? true) ? [[i.id, i.matched]] : [])));
  }

  /** For tests and tools: resolves once every title has been matched to genres. */
  async sorted(): Promise<void> {
    await this.#sorting;
  }
  /** For tests and tools: resolves once nothing is left to embed. */
  async embedded(): Promise<void> {
    await Promise.all(this.#working.values());
  }

  /** Embedders whose index is usable: it covers nearly every movie and series. Episodes come last. */
  #ready(): Embedder[] {
    const titles = [...this.#items.values()].filter((i) => i.type !== 'Episode').length;
    return this.#embedders.filter((e) => titles > 0 && (this.#done.get(e.fingerprint) ?? 0) >= titles * 0.95);
  }
  /** Vectors of movies and series from the best embedder that is ready. */
  async titleVectors(): Promise<{ fingerprint: string; map: Map<string, number[]> } | undefined> {
    const e = this.#ready()[0];
    if (!e) return undefined;
    if (this.#vectors?.key !== e.fingerprint) {
      const read = (this.#vectors = { key: e.fingerprint, map: this.#store.vectors(e.fingerprint, TITLES) });
      // One failure must not be the answer from then on.
      read.map.catch(() => this.#vectors === read && (this.#vectors = undefined));
    }
    return { fingerprint: e.fingerprint, map: await this.#vectors.map };
  }

  // ---- Themes and recommendations ----

  /**
   * Groups the library again when there is no grouping, or when more than 5% of it has changed. Until that is done the
   * earlier themes are given, or none when it takes long.
   */
  async themes(): Promise<Theme[]> {
    const vectors = await this.titleVectors();
    if (!vectors) return [];
    const { fingerprint, map } = vectors;
    const old = this.#themes;
    const known = new Set(old?.themes.flatMap((t) => t.items));
    const gone = [...known].filter((id) => !map.has(id)).length;
    const change = old ? Math.abs(map.size - old.titles) + gone : Infinity;
    if (this.#leads && (!old || old.fingerprint !== fingerprint || change > Math.max(1, map.size * 0.05))) {
      const grouped = this.#regroup(fingerprint, map);
      let timer: NodeJS.Timeout | undefined;
      // Counted from its start, so that Home does not take this long again and again.
      const left = groupingWait(old) - (performance.now() - this.#groupingFrom);
      await Promise.race([grouped, new Promise((r) => (timer = setTimeout(r, Math.max(0, left))))]);
      clearTimeout(timer);
    }
    if (this.#leads && !this.#grouping) this.#naming ??= this.#nameThemes().catch(() => {}).finally(() => (this.#naming = undefined));
    return (this.#themes?.themes ?? []).map((t) => ({ ...t, items: t.items.filter((id) => this.#items.has(id)) }));
  }
  #regroup(fingerprint: string, map: ReadonlyMap<string, number[]>): Promise<void> {
    return (this.#grouping ??= this.#group(fingerprint, map).catch(() => {}).finally(() => (this.#grouping = undefined)));
  }
  async #group(fingerprint: string, map: ReadonlyMap<string, number[]>): Promise<void> {
    this.#groupingFrom = performance.now();
    const old = this.#themes;
    const { signal } = this.#work;
    signal.throwIfAborted();
    // As they are now, since the library may change meanwhile.
    const themes = await between(findThemes(new Map(this.#items), new Map(map), old?.themes), signal);
    signal.throwIfAborted();
    this.#themes = { fingerprint, titles: map.size, themes };
    await this.#store.setState('themes', JSON.stringify(this.#themes));
    // Whoever asked meanwhile got the earlier ones, or none.
    if (performance.now() - this.#groupingFrom > groupingWait(old)) this.#onThemes?.();
  }
  /** One at a time, since the model is slow and nobody is waiting. */
  async #nameThemes(): Promise<void> {
    const state = this.#themes;
    const llm = this.#llmFor('theme');
    if (!state || !llm) return;
    let better = false;
    for (const [i, theme] of state.themes.entries()) {
      if (theme.written || this.#tried.has(theme.id)) continue;
      this.#tried.add(theme.id);
      const taken = state.themes.filter((t) => t.written).map((t) => t.name);
      let named: Theme | undefined;
      try {
        named = await nameTheme(theme, this.#items, llm, taken, this.#work.signal);
      } catch {
        // Too busy, so this one and the rest are asked about another time.
        this.#tried.delete(theme.id);
        break;
      }
      if (this.#themes !== state) return;
      if (!named) continue;
      state.themes[i] = named;
      better = true;
      await this.#store.setState('themes', JSON.stringify(state));
    }
    if (better) this.#onThemes?.();
  }

  /** Undefined until the library has been learned. */
  async home(taste: Taste, visible?: Visible): Promise<Home | undefined> {
    const vectors = await this.titleVectors();
    if (!vectors) return undefined;
    const sees = (id: string) => visible?.has(id) ?? true;
    const { picks, fit } = recommend(taste, this.#items, visible ? new Map([...vectors.map].filter(([id]) => sees(id))) : vectors.map);
    const out = new Set(taste.exclude);
    const because: Home['because'] = [];
    for (const seed of taste.seeds) {
      if (because.length === 3) break;
      const items = (await this.similar(seed, 24, visible)).map((f) => f.id).filter((id) => !out.has(id)).slice(0, 14);
      // Two rows about the same thing are one too many.
      if (items.length < 4 || because.some((b) => b.items.filter((i) => items.includes(i)).length > items.length / 3)) continue;
      because.push({ seed, items });
    }
    // Its name was made from all its titles, so a theme that is mostly hidden stays hidden.
    const themes = (await this.themes()).flatMap((t) => {
      const items = t.items.filter(sees);
      return items.length === t.items.length ? [t] : items.length >= Math.max(4, t.items.length / 2) ? [{ ...t, items }] : [];
    });
    const liking = (t: Theme) => t.items.reduce((s, id) => s + (fit[id] ?? 0), 0) / t.items.length;
    return { picks, fit, because, themes: themes.toSorted((a, b) => liking(b) - liking(a)) };
  }

  // ---- Asking it ----

  async search(text: string, options: { filter?: Filter; limit?: number; episodes?: number; signal?: AbortSignal | undefined; viewer?: string | undefined; also?: ReadonlySet<string>; /** What the titles should not be about. */ avoid?: readonly string[] } = {}): Promise<SearchAnswer> {
    const { filter = {}, limit = 60, episodes = 12, signal, viewer, also, avoid = [] } = options;
    const words = text.trim();
    if (!words) return { titles: [], episodes: [], meaning: false };
    const asked = await this.#embedded([words, ...avoid.map(avoidedText)], viewer, signal);
    const types = filter.types ?? TITLES;
    const wantsTitles = types.filter((t) => t !== 'Episode');
    const one = async (of: ItemType[], size: number): Promise<Found[]> => {
      // The store does not know the viewer's own genres, so with those it gives everything, to choose from here.
      const own = also?.size ? { ...filter, types: of } : undefined;
      const [f, most] = own ? [{ ...own, genres: undefined, notGenres: undefined }, Math.max(size, this.#items.size)] : [{ ...filter, types: of }, avoid.length ? this.#items.size : size];
      const kept = (hits: Hit[]) => (own ? hits.filter((h) => fits(this.#items.get(h.id), own, also)).slice(0, size) : hits);
      const [vector, ...away] = asked?.vectors ?? [];
      const [found, [wanted, ...rest]] = await Promise.all([
        Promise.all([this.#store.lexical(words, f, most), asked && vector ? this.#store.nearest(asked.fingerprint, vector, f, most) : []]),
        asked && vector && away.length ? this.#scores(asked.fingerprint, [vector, ...away], of) : [],
      ]);
      let [byWord, near] = found.map(kept) as [Hit[], Hit[]];
      if (wanted) {
        const avoided = closest(rest);
        byWord = byWord.filter((h) => !unwanted(h.id, avoided, wanted));
        near = steered(near.map((h) => h.id), avoided, wanted).map((id) => ({ id, score: wanted.get(id) ?? 0 }));
        return this.#merge(words, byWord.slice(0, size), near.slice(0, size), of, filter).filter((x) => !unwanted(x.id, avoided, wanted)).slice(0, size);
      }
      return this.#merge(words, byWord, near, of, filter).slice(0, size);
    };
    const [titles, parts] = await Promise.all([
      wantsTitles.length ? one(wantsTitles, limit) : [],
      episodes || types.includes('Episode') ? one(['Episode'], types.includes('Episode') ? limit : episodes) : [],
    ]);
    return {
      titles, meaning: asked !== undefined,
      // An episode is only offered beside movies and shows when its own name was typed or its plot says so.
      episodes: types.includes('Episode') ? parts : parts.filter((p) => p.why.includes('words') || p.why.includes('title')),
    };
  }

  async #embedded(texts: readonly string[], viewer?: string, signal?: AbortSignal): Promise<{ fingerprint: string; vectors: number[][] } | undefined> {
    const found = await embedQueries(texts, this.#ready().map((e) => this.#embedderFor(e, 'query', viewer)), signal);
    signal?.throwIfAborted();
    return found;
  }
  /** How close every title of these types is to each vector. */
  #scores(fingerprint: string, vectors: readonly number[][], types: ItemType[]): Promise<Scores[]> {
    return Promise.all(vectors.map(async (v) => scoresOf(await this.#store.nearest(fingerprint, v, { types }, this.#items.size))));
  }

  #vocabulary(lists: readonly string[]): Vocabulary {
    this.#genres ??= [...new Set([...this.#items.values()].flatMap((i) => i.genres))].toSorted();
    return { genres: this.#genres, people: this.people, lists, titles: this.titles };
  }
  /** What a prompt means, without a language model. `lists` are the viewer's own, by name. */
  read(text: string, lists: readonly string[] = []): Reading {
    return readPrompt(text, this.#vocabulary(lists));
  }
  /** What was said, with names from the library put right. Empty when nothing was. */
  async hear(audio: Float32Array, visible?: Visible, signal?: AbortSignal, viewer?: string): Promise<string> {
    if (!this.#recogniser) throw new Error('There is no speech model');
    const text = await this.#recogniser.transcribe(audio, signal, (resource, work) => this.#gate.run(resource, { kind: 'speech', viewer, signal }, work)).catch((e: unknown) => {
      if (isBusy(e) || refused(e)) throw new AiError('busy', 'Too many people are speaking at once. Try again in a moment');
      throw e;
    });
    const titles = visible ? new TitleIndex([...this.#items.values()].filter((i) => i.type !== 'Episode' && visible.has(i.id))) : this.titles;
    return correct(text, { titles, people: this.people });
  }
  /** What the language model makes of it. Undefined without one, when it fails, or when it is too busy. */
  async plan(text: string, lists: readonly string[] = [], signal?: AbortSignal, viewer?: string): Promise<QueryPlan | undefined> {
    this.#quietUntil = Date.now() + QUIET_MS;
    this.#aside?.abort();
    const llm = this.#llmFor('question', viewer);
    return llm && planPrompt(text, llm, this.#vocabulary(lists), signal ? { signal } : {});
  }

  /**
   * Carries out a plan. `only`, `not` and `also` are ids that depend on the viewer: `not` may be what they have watched, and
   * `also` are titles that fit the genres by what they changed by hand.
   */
  async find(plan: QueryPlan, options: { only?: string[] | undefined; not?: string[] | undefined; also?: string[] | undefined; limit?: number; visible?: Visible; signal?: AbortSignal; viewer?: string } = {}): Promise<PlanAnswer> {
    const { limit = 60, visible, signal, viewer } = options;
    const { filters: f, sort } = plan;
    const filter: Filter = {
      genres: f.genres, notGenres: f.notGenres, people: f.people, notPeople: f.notPeople, yearFrom: f.yearFrom ?? undefined, yearTo: f.yearTo ?? undefined,
      maxRuntime: f.maxRuntimeMinutes === null ? undefined : f.maxRuntimeMinutes * 60 + 59, minRating: f.minRating ?? undefined,
      ...(f.types.length ? { types: f.types } : {}),
    };
    const only = options.only && new Set(options.only);
    const not = new Set(options.not);
    const also = new Set(options.also);
    const without: Filter = { notGenres: f.notGenres, notPeople: f.notPeople };
    const leaves = f.notGenres.length + f.notPeople.length > 0;
    // An episode often lists no genres and nobody but its guests, and has those of its show.
    const spares = (id: string) => {
      const show = leaves ? this.#items.get(id)?.seriesId : undefined;
      return !show || (!not.has(show) && (!this.#items.has(show) || fits(this.#items.get(show), without, also)));
    };
    const open = (id: string) => (visible?.has(id) ?? true) && !not.has(id) && (only?.has(id) ?? true) && spares(id);
    const avoid = plan.avoid.slice(0, MOST_AVOIDED).map((a) => a.slice(0, 100));
    const types = f.types.length ? f.types : TITLES;
    /** For a list that no text has put in order. Says whether it could. */
    const spare = async (list: Found[]): Promise<[Found[], boolean]> => {
      const asked = avoid.length ? await this.#embedded(avoid.map(avoidedText), viewer, signal) : undefined;
      return asked ? [spared(list, closest(await this.#scores(asked.fingerprint, asked.vectors, types))), true] : [list, !avoid.length];
    };
    const arrange = (list: Found[]) => {
      const kept = list.filter((x) => open(x.id));
      if (sort === 'relevance') return kept.slice(0, limit);
      const value = (x: Found) => {
        const i = this.#items.get(x.id);
        return sort === 'rating' ? (i?.rating ?? 0) : sort === 'newest' ? Date.parse(i?.added ?? '') || 0 : -(i?.runtime ?? Infinity);
      };
      // With a description too, only titles that fit it well are put in order.
      return (text || plan.referenceTitle ? kept.slice(0, 24) : kept).toSorted((a, b) => value(b) - value(a)).slice(0, limit);
    };
    const named = plan.referenceTitle ? this.titles.find(plan.referenceTitle, { limit: 1, atLeast: 0.5, keep: (i) => visible?.has(i.id) ?? true })[0] : undefined;
    const reference = named && { id: named.item.id, score: named.score };
    const text = [plan.semanticQuery, plan.lexicalQuery].filter(Boolean).join(' ');
    if (plan.intent === 'similar_to' && reference) {
      const alike = (await this.similar(reference.id, 200, visible)).filter((x) => fits(this.#items.get(x.id), filter, also));
      const [list, meaning] = await spare(alike.filter((x) => open(x.id)));
      return { titles: arrange(list), episodes: [], meaning: true, reference, leftOut: { genres: true, people: true, meaning } };
    }
    if (text) {
      // Enough to still fill the page after the viewer's own limits.
      const found = await this.search(text, { filter, signal, viewer, also, avoid, limit: only || visible || not.size ? 1000 : Math.max(limit, 60), ...(visible || leaves ? { episodes: 200 } : {}) });
      return { titles: arrange(found.titles), episodes: arrange(found.episodes).slice(0, 12), meaning: found.meaning, reference, leftOut: { genres: true, people: true, meaning: found.meaning || !avoid.length } };
    }
    const all = [...this.#items.values()].filter((i) => (f.types.length ? true : i.type !== 'Episode') && fits(i, filter, also));
    const titles = all.toSorted((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).map((i): Found => ({ id: i.id, score: i.rating ?? 0, why: [] }));
    const [list, meaning] = await spare(titles.filter((x) => open(x.id)));
    return { titles: arrange(list), episodes: [], meaning: false, reference, leftOut: { genres: true, people: true, meaning } };
  }

  #merge(text: string, byWord: Hit[], near: Hit[], types: ItemType[], filter: Filter): Found[] {
    const found = new Map<string, Found>();
    const add = (id: string, score: number, why: Why, person?: string) => {
      const f = found.get(id) ?? { id, score: 0, why: [] };
      f.score += score;
      f.why.push(why);
      if (person) f.person = person;
      found.set(id, f);
    };
    const wordWeight = near.length ? this.#wordsWeight : 1;
    // A name outranks everything else; a near miss is a strong hint.
    const allowed = new Set([...byWord, ...near].map((h) => h.id));
    const plainFilter = Object.entries(filter).every(([k, v]) => k === 'types' || v === undefined || (Array.isArray(v) && !v.length));
    const names = types.includes('Episode') ? new TitleIndex([...this.#items.values()].filter((i) => i.type === 'Episode' && allowed.has(i.id))) : this.titles;
    for (const { item, score } of names.find(text, { limit: 20, keep: (i) => types.includes(i.type) && (plainFilter || allowed.has(i.id)) })) {
      add(item.id, score >= 0.7 ? score : score / 40, 'title');
    }
    const person = this.#personIn(text);
    if (person) {
      const alone = person.toLowerCase() === text.toLowerCase();
      for (const h of byWord) {
        const item = this.#items.get(h.id);
        if (item?.people.includes(person)) add(h.id, alone ? 0.5 : 1 / RANK, 'person', person);
      }
    }
    byWord.forEach((h, i) => add(h.id, wordWeight / (RANK + i), 'words'));
    near.forEach((h, i) => add(h.id, 1 / (RANK + i), 'meaning'));
    return [...found.values()].toSorted((a, b) => b.score - a.score);
  }
  /** A full name from the library that appears in the text. */
  #personIn(text: string): string | undefined {
    const words = text.toLowerCase().split(/\s+/);
    for (let size = 4; size > 1; size--) {
      for (let i = 0; i + size <= words.length; i++) {
        const person = this.people.get(words.slice(i, i + size).join(' ').replace(/[,.!?]$/, ''));
        if (person) return person;
      }
    }
    return undefined;
  }

  /** Titles like this one. An episode stands for its series. */
  async similar(id: string, limit = 14, visible?: Visible): Promise<Found[]> {
    const asked = this.#items.get(id);
    const item = asked?.type === 'Episode' && asked.seriesId ? this.#items.get(asked.seriesId) : asked;
    const sees = (x: string) => visible?.has(x) ?? true;
    if (!item || !sees(item.id)) return [];
    const vectors = await this.titleVectors();
    const mine = vectors?.map.get(item.id);
    if (!vectors || !mine) return this.#alikeOnPaper(item, limit, sees);
    const scored = [...vectors.map].flatMap(([other, v]) => {
      const o = this.#items.get(other);
      return !o || other === item.id || !sees(other) ? [] : [{ id: other, score: dot(mine, v) + 0.1 * onPaper(item, o), why: ['meaning'] as Why[] }];
    });
    // One more from the same collection is welcome; a row of sequels is not.
    const groups = new Set(item.collections);
    let mates = 0;
    const ranked = scored.toSorted((a, b) => b.score - a.score).filter((s) => {
      const mate = this.#items.get(s.id)?.collections.some((c) => groups.has(c));
      return !mate || ++mates <= 3;
    });
    return diversify(ranked, vectors.map, limit, 0.15);
  }
  /**
   * Titles that are closer to this one than the library as a whole, closest first and without the variety that
   * `similar` adds. The score is in standard deviations. Undefined when the index cannot tell.
   */
  async standouts(id: string, atLeast: number, visible?: Visible): Promise<{ id: string; score: number }[] | undefined> {
    const vectors = await this.titleVectors();
    const mine = vectors?.map.get(id);
    if (!vectors || !mine || !(visible?.has(id) ?? true)) return undefined;
    const others = [...vectors.map].filter(([other]) => other !== id && this.#items.has(other) && (visible?.has(other) ?? true));
    const scores = standardised(others.map(([, v]) => dot(mine, v)));
    return others.map(([other], i) => ({ id: other, score: scores[i] as number })).filter((x) => x.score >= atLeast).toSorted((a, b) => b.score - a.score).slice(0, 1000);
  }
  #alikeOnPaper(item: IndexItem, limit: number, sees: (id: string) => boolean): Found[] {
    return [...this.#items.values()]
      .filter((o) => o.type !== 'Episode' && o.id !== item.id && sees(o.id))
      .map((o) => ({ id: o.id, score: onPaper(item, o), why: ['words'] as Why[] }))
      .filter((x) => x.score > 0.2)
      .toSorted((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}

/** Which queue its requests belong in. One that does not say runs here, if it makes vectors. */
const placeOf = (model: AiProvider | Embedder): Resource =>
  model.resource ?? ('chatJson' in model ? { key: 'llm', name: 'language model', job: 'llm', at: 'hosted' } : BUILT_IN_MODELS);

/** The same rules as the stores apply, for lists made without them. */
function matches(i: IndexItem | undefined, f: Filter): boolean {
  if (!i) return false;
  const genres = i.genres.map((g) => g.toLowerCase());
  const people = i.people.join('\n').toLowerCase();
  return (
    (!f.types?.length || f.types.includes(i.type)) && (f.genres ?? []).every((g) => genres.includes(g.toLowerCase())) &&
    !(f.notGenres ?? []).some((g) => genres.includes(g.toLowerCase())) &&
    (f.people ?? []).every((p) => people.includes(p.toLowerCase())) &&
    !(f.notPeople ?? []).some((p) => people.split('\n').includes(p.toLowerCase())) &&
    (f.yearFrom === undefined || (i.year ?? -Infinity) >= f.yearFrom) && (f.yearTo === undefined || (i.year ?? Infinity) <= f.yearTo) &&
    (f.maxRuntime === undefined || (i.runtime ?? Infinity) <= f.maxRuntime) && (f.minRating === undefined || (i.rating ?? 0) >= f.minRating)
  );
}

/** The same, where the viewer changed the genres of some titles by hand. */
const fits = (i: IndexItem | undefined, f: Filter, also: ReadonlySet<string> | undefined): boolean => matches(i, i && also?.has(i.id) ? { ...f, genres: undefined, notGenres: undefined } : f);

/** How much two titles share in genres, people and age, from 0 to 1. */
function onPaper(a: IndexItem, b: IndexItem): number {
  const share = (x: string[], y: string[]) => (x.length && y.length ? x.filter((v) => y.includes(v)).length / Math.min(x.length, y.length) : 0);
  const years = a.year && b.year ? Math.max(0, 1 - Math.abs(a.year - b.year) / 30) : 0;
  return 0.5 * share(a.genres, b.genres) + 0.3 * Math.min(1, 2 * share(a.people.slice(0, 6), b.people.slice(0, 6))) + 0.1 * years + (a.type === b.type ? 0.1 : 0);
}
