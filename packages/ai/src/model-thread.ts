/** Runs inside a thread of its own (see beside.ts): opens one built-in model and answers what it is asked. */
import { parentPort, workerData } from 'node:worker_threads';
import { openBuiltIn } from './local.ts';
import type { Answer, Asked, Opened, ThreadFor } from './beside.ts';
import { builtInSpeech } from './speech-local.ts';

const port = parentPort;
if (!port) throw new Error('This file runs as a thread');
const { job, models } = workerData as ThreadFor;

const open = async (): Promise<{ name: string; work: (asked: Asked, signal: AbortSignal) => Promise<unknown> } | undefined> => {
  if (job === 'embed') {
    const model = await openBuiltIn(models);
    return model && { name: model.fingerprint, work: async (a, signal) => (await model.embed(a.texts ?? [], a.kind ?? 'document', signal)).map((v) => Float64Array.from(v)) };
  }
  const model = await builtInSpeech(models)?.();
  return model && { name: model.name, work: (a, signal) => model.transcribe(a.audio ?? new Float32Array(), signal) };
};

const model = await open();
const stops = new Map<number, AbortController>();
// One after the other: the model works on the thread that asks it, so two at once would only take turns.
let last: Promise<unknown> = Promise.resolve();
port.on('message', (asked: Asked) => {
  if (asked.stop) return stops.get(asked.id)?.abort();
  if (asked.end) {
    for (const s of stops.values()) s.abort();
    void last.then(() => port.close());
    return;
  }
  const stop = new AbortController();
  stops.set(asked.id, stop);
  last = last.then(async () => {
    let answer: Answer;
    try {
      // Lets a message that takes the question back arrive first.
      await new Promise((r) => setImmediate(r));
      stop.signal.throwIfAborted();
      answer = { id: asked.id, value: await model?.work(asked, stop.signal) };
    } catch (e) {
      answer = { id: asked.id, error: (e as Error).message };
    }
    stops.delete(asked.id);
    port.postMessage(answer);
  });
});
port.postMessage({ name: model?.name } satisfies Opened);
