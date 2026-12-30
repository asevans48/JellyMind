/**
 * The built-in models in threads of their own. The library that runs them works on the thread that asks, for a fifth
 * of a second or more a text on a small machine, and a server with several viewers cannot stand still for that long.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Embedder } from './embedder.ts';
import { SPEECH_BUILT_IN } from './models.ts';
import { BUILT_IN_MODELS } from './resource.ts';
import type { Recogniser } from './speech.ts';

export interface ThreadFor { job: 'embed' | 'speech'; models: string }
/** The first message: what the model is called, or nothing when it could not be opened. */
export interface Opened { name: string | undefined }
export interface Asked { id: number; stop?: true; end?: true; texts?: readonly string[]; kind?: 'query' | 'document'; audio?: Float32Array }
export interface Answer { id: number; value?: unknown; error?: string }

const open = new Set<ModelThread>();
/**
 * Before the process ends: a thread that is stopped in the middle of a text takes the whole process down with it.
 * Waits for the texts being worked on, and no others.
 */
export async function closeModels(): Promise<void> {
  await Promise.all([...open].map((t) => t.close()));
}

class ModelThread {
  readonly name: string;
  readonly #worker: Worker;
  readonly #waiting = new Map<number, { done: (value: unknown) => void; failed: (e: Error) => void }>();
  #last = 0;
  #ended: Error | undefined;
  readonly #end: (e: Error) => void;
  readonly #gone: Promise<void>;

  private constructor(worker: Worker, name: string) {
    this.#worker = worker;
    this.name = name;
    // A model with nothing to do is no reason to keep running. One that is asked something is.
    worker.unref();
    worker.on('message', (a: Answer) => {
      const waiting = this.#waiting.get(a.id);
      this.#settled(a.id);
      if (a.error !== undefined) waiting?.failed(new Error(a.error));
      else waiting?.done(a.value);
    });
    this.#end = (e) => {
      open.delete(this);
      this.#ended ??= e;
      for (const w of this.#waiting.values()) w.failed(this.#ended);
      this.#waiting.clear();
    };
    worker.on('error', this.#end);
    this.#gone = new Promise((resolve) => {
      worker.on('exit', () => {
        this.#end(new Error('The built-in model has stopped'));
        resolve();
      });
    });
    open.add(this);
  }

  /** Undefined when the model is not there or this machine cannot run it. */
  static async open(data: ThreadFor): Promise<ModelThread | undefined> {
    const worker = new Worker(new URL('./model-thread.ts', import.meta.url), { workerData: data });
    const name = await new Promise<string | undefined>((resolve) => {
      worker.once('message', (m: Opened) => resolve(m.name));
      worker.once('error', () => resolve(undefined));
      worker.once('exit', () => resolve(undefined));
    });
    if (name !== undefined) return new ModelThread(worker, name);
    await worker.terminate();
    return undefined;
  }

  ask(what: Omit<Asked, 'id' | 'stop' | 'end'>, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    if (this.#ended) return Promise.reject(this.#ended);
    const id = ++this.#last;
    return new Promise((resolve, reject) => {
      const stop = () => {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread, not a window
        this.#worker.postMessage({ id, stop: true } satisfies Asked);
        this.#settled(id);
        reject(signal?.reason as Error);
      };
      signal?.addEventListener('abort', stop, { once: true });
      const over = <T>(then: (value: T) => void) => (value: T) => {
        signal?.removeEventListener('abort', stop);
        then(value);
      };
      this.#waiting.set(id, { done: over(resolve), failed: over(reject) });
      this.#worker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread, not a window
      this.#worker.postMessage({ id, ...what } satisfies Asked);
    });
  }

  #settled(id: number): void {
    this.#waiting.delete(id);
    if (!this.#waiting.size && !this.#ended) this.#worker.unref();
  }

  async close(): Promise<void> {
    if (!this.#ended) {
      this.#end(new Error('The built-in model has stopped'));
      this.#worker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread, not a window
      this.#worker.postMessage({ id: 0, end: true } satisfies Asked);
    }
    await this.#gone;
  }
}

/** `openBuiltIn` of local.ts, in a thread of its own. */
export async function openBuiltInBeside(models: string): Promise<(Embedder & { close(): Promise<void> }) | undefined> {
  const thread = await ModelThread.open({ job: 'embed', models });
  return thread && {
    fingerprint: thread.name,
    resource: BUILT_IN_MODELS,
    // A plain array comes out of a thread with every number packed on its own. Comparing titles then takes twice as long.
    embed: async (texts, kind, signal) => ((await thread.ask({ texts, kind }, signal)) as Float64Array[]).map((v) => Array.from(v)),
    close: () => thread.close(),
  };
}

/** `builtInSpeech` of speech-local.ts, in a thread of its own that starts when somebody first speaks. */
export function builtInSpeechBeside(models: string): (() => Promise<(Recogniser & { close(): Promise<void> }) | undefined>) | undefined {
  if (!existsSync(join(models, SPEECH_BUILT_IN.name, SPEECH_BUILT_IN.decoder))) return undefined;
  return async () => {
    const thread = await ModelThread.open({ job: 'speech', models });
    return thread && {
      name: thread.name,
      resource: BUILT_IN_MODELS,
      transcribe: (audio, signal) => thread.ask({ audio }, signal) as Promise<string>,
      close: () => thread.close(),
    };
  };
}
