import { utilityProcess, type UtilityProcess } from 'electron';
import type { IndexItem, IndexStatus } from '@jellymind/core';
import type { IndexView } from '../api.ts';
import { missingRuntime } from './runtime.ts';
import type { CoreCalls, OpenOptions, Reply } from '../worker/protocol.ts';

/** The index, wherever it is. */
export interface Index extends Pick<CoreCalls, 'read' | 'hear' | 'plan' | 'find' | 'home' | 'similar' | 'standouts' | 'genres'> {
  readonly thinks: boolean;
  view(): IndexView;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export type Phase = 'starting' | 'reading' | 'open' | 'failed';

export function viewOf(phase: Phase, status: IndexStatus | undefined): IndexView {
  const embedders = status?.embedders ?? [];
  const best = embedders.find((e) => !e.working) ?? embedders.toSorted((a, b) => b.done - a.done)[0];
  const items = status?.items ?? 0;
  const queues = status?.queues?.filter((q) => q.job !== 'built-in') ?? [];
  const queue = queues.find((q) => q.job === 'llm') ?? queues[0];
  const learning = best !== undefined && best.done < items;
  return {
    state: phase === 'open' ? (learning ? 'learning' : 'ready') : phase,
    items, matched: status?.matched ?? 0, ...(status?.sorted ? { sorted: status.sorted } : {}), usable: phase !== 'failed' && (status?.usable ?? false), hears: phase !== 'failed' && (status?.hears ?? false), learned: best?.done ?? 0, builtIn: best?.name.startsWith('local:') ?? false,
    ...(queue && phase !== 'failed' ? { queue: { limit: queue.limit, waiting: queue.waiting } } : {}),
    ...(best ? { model: best.name.replace(/^\w+:/, '').replace(/[@:].*$/, '') } : {}),
  };
}

/** The process before this one, which may still hold the index file. */
let before: Promise<unknown> = Promise.resolve();

/** Starts the index process and talks to it. The app keeps working without it, on plain word search. */
export class CoreHost implements Index {
  readonly #file: string;
  readonly #options: OpenOptions;
  readonly #read: () => AsyncIterable<IndexItem[]>;
  readonly #changed: (view: IndexView) => void;
  readonly #themes: () => void;
  #child: UtilityProcess | undefined;
  #waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
  #next = 0;
  #status: IndexStatus | undefined;
  #phase: Phase = 'starting';
  #falls = 0;
  #remedy: string | undefined;
  #closed = false;
  #syncing: Promise<void> | undefined;
  #again = false;

  constructor(file: string, options: OpenOptions, read: () => AsyncIterable<IndexItem[]>, changed: (view: IndexView) => void, themes: () => void) {
    this.#file = file;
    this.#options = options;
    this.#read = read;
    this.#changed = changed;
    this.#themes = themes;
    void before.then(() => !this.#closed && this.#start());
  }

  #start(): void {
    const child = utilityProcess.fork(this.#file, [], { serviceName: 'JellyMind index', stdio: 'inherit' });
    this.#child = child;
    child.on('message', (reply: Reply) => {
      if ('status' in reply) {
        this.#status = reply.status;
        return this.#tell();
      }
      if ('themes' in reply) return this.#themes();
      const waiting = this.#waiting.get(reply.id);
      this.#waiting.delete(reply.id);
      if ('problem' in reply) waiting?.no(new Error(reply.problem));
      else waiting?.ok(reply.ok);
    });
    child.on('exit', (code) => {
      if (!this.#closed) console.error('The index process stopped with code', code);
      for (const w of this.#waiting.values()) w.no(new Error('The index stopped'));
      this.#waiting.clear();
      this.#child = undefined;
      if (this.#closed) return;
      // Asked only now, because nearly everywhere nothing is missing.
      if (!this.#status) this.#remedy = missingRuntime();
      this.#status = undefined;
      this.#set('failed');
      if (++this.#falls <= 3) setTimeout(() => !this.#closed && this.#start(), 2000 * this.#falls);
    });
    this.#ask('open', this.#options).then((status) => {
      this.#status = status;
      return this.sync();
    }).catch(() => {
      // Reading the server can fail and be tried again later. An index that did not open needs a new process.
      if (this.#status) this.#set('failed');
      else child.kill();
    });
  }
  #ask<K extends keyof CoreCalls>(call: K, ...args: Parameters<CoreCalls[K]>): ReturnType<CoreCalls[K]> {
    return new Promise((ok, no) => {
      if (!this.#child) return no(new Error('The index is not running'));
      const id = ++this.#next;
      this.#waiting.set(id, { ok, no });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      this.#child.postMessage({ id, call, args });
    }) as ReturnType<CoreCalls[K]>;
  }
  #set(phase: Phase): void {
    this.#phase = phase;
    this.#tell();
  }
  #tell(): void {
    this.#changed(this.view());
  }

  view(): IndexView {
    return { ...viewOf(this.#phase, this.#status), ...(this.#phase === 'failed' && this.#remedy ? { remedy: this.#remedy } : {}) };
  }

  /** Brings the index in line with the server. A call during a sync runs one more after it. */
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#again = true;
      return this.#syncing;
    }
    const from = this.#phase;
    this.#syncing = (async () => {
      do {
        this.#again = false;
        this.#set('reading');
        const ids: string[] = [];
        for await (const items of this.#read()) {
          await this.#ask('put', items);
          ids.push(...items.map((i) => i.id));
        }
        await this.#ask('settle', ids);
        this.#set('open');
      } while (this.#again && !this.#closed);
    })().catch((e: unknown) => {
      // What was read before can still be searched.
      if (this.#phase === 'reading') this.#set(from === 'open' ? 'open' : 'failed');
      throw e;
    }).finally(() => {
      this.#syncing = undefined;
    });
    return this.#syncing;
  }
  read: CoreCalls['read'] = (text, lists) => this.#ask('read', text, lists);
  hear: CoreCalls['hear'] = (pcm) => this.#ask('hear', pcm);
  plan: CoreCalls['plan'] = (text, lists) => this.#ask('plan', text, lists);
  find: CoreCalls['find'] = (plan, options) => this.#ask('find', plan, options);
  get thinks(): boolean {
    return this.#status?.llm ?? false;
  }
  home: CoreCalls['home'] = (taste) => this.#ask('home', taste);
  similar: CoreCalls['similar'] = (id, limit) => this.#ask('similar', id, limit);
  standouts: CoreCalls['standouts'] = (id, atLeast) => this.#ask('standouts', id, atLeast);

  genres: CoreCalls['genres'] = () => this.#ask('genres');

  close(): Promise<void> {
    this.#closed = true;
    const child = this.#child;
    if (!child) return Promise.resolve();
    const gone = new Promise<void>((done) => child.once('exit', () => done()));
    before = gone;
    void Promise.race([this.#ask('close').catch(() => {}), new Promise((r) => setTimeout(r, 2000))]).then(() => child.kill());
    return gone;
  }
}
