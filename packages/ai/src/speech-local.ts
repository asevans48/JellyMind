import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-node';
import { SPEECH_BUILT_IN, type SpeechModel } from './models.ts';
import { BUILT_IN_MODELS, threadsFor } from './resource.ts';
import { hasSpeech, LONGEST_SECONDS, SAMPLE_RATE, type Recogniser } from './speech.ts';

const START = 1n;
const END = 2n;
/** The model writes at most about this many word pieces for a second of speech. More means it is repeating itself. */
const PER_SECOND = 6.5;

/** Runs a Moonshine speech model on this machine's CPU. English only. Nothing leaves the machine. */
export class LocalRecogniser implements Recogniser {
  readonly name: string;
  readonly resource = BUILT_IN_MODELS;
  readonly #model: SpeechModel;
  readonly #tokenizer: Tokenizer;
  readonly #encoder: ort.InferenceSession;
  readonly #decoder: ort.InferenceSession;

  private constructor(model: SpeechModel, tokenizer: Tokenizer, encoder: ort.InferenceSession, decoder: ort.InferenceSession) {
    this.name = `local:${model.name}`;
    this.#model = model;
    this.#tokenizer = tokenizer;
    this.#encoder = encoder;
    this.#decoder = decoder;
  }
  static async open(folder: string, model: SpeechModel): Promise<LocalRecogniser> {
    const json = async (name: string) => JSON.parse(await readFile(join(folder, name), 'utf8')) as object;
    const tokenizer = new Tokenizer(await json('tokenizer.json'), await json('tokenizer_config.json'));
    const options = { intraOpNumThreads: threadsFor(availableParallelism()), interOpNumThreads: 1, logSeverityLevel: 3 as const };
    const [encoder, decoder] = await Promise.all([model.encoder, model.decoder].map((f) => ort.InferenceSession.create(join(folder, f), options)));
    return new LocalRecogniser(model, tokenizer, encoder as ort.InferenceSession, decoder as ort.InferenceSession);
  }
  async close(): Promise<void> {
    await Promise.all([this.#encoder.release(), this.#decoder.release()]);
  }

  async transcribe(sound: Float32Array, signal?: AbortSignal): Promise<string> {
    if (!hasSpeech(sound)) return '';
    const audio = sound.slice(0, LONGEST_SECONDS * SAMPLE_RATE);
    const heard = (await this.#encoder.run({ input_values: new ort.Tensor('float32', audio, [1, audio.length]) }))['last_hidden_state'] as ort.Tensor;
    const { heads, headSize, layers } = this.#model;
    let past: Record<string, ort.Tensor> = {};
    for (let i = 0; i < layers; i++) {
      for (const k of ['decoder.key', 'decoder.value', 'encoder.key', 'encoder.value']) {
        past[`past_key_values.${i}.${k}`] = new ort.Tensor('float32', new Float32Array(0), [1, heads, 0, headSize]);
      }
    }
    const written: bigint[] = [];
    let last = START;
    const most = Math.ceil((audio.length / SAMPLE_RATE) * PER_SECOND) + 2;
    while (written.length < most) {
      signal?.throwIfAborted();
      const first = written.length === 0;
      const out = await this.#decoder.run({
        input_ids: new ort.Tensor('int64', [last], [1, 1]), encoder_hidden_states: heard, use_cache_branch: new ort.Tensor('bool', [!first], [1]), ...past,
      });
      // What was heard is worked out once, in the first step. Later steps leave those outputs empty.
      past = Object.fromEntries(Object.keys(past).map((k) => [k, k.includes('.encoder.') && !first ? (past[k] as ort.Tensor) : (out[k.replace('past_key_values', 'present')] as ort.Tensor)]));
      const scores = (out['logits'] as ort.Tensor).data as Float32Array;
      let best = 0;
      for (let i = 1; i < scores.length; i++) if ((scores[i] ?? 0) > (scores[best] ?? 0)) best = i;
      last = BigInt(best);
      if (last === END) break;
      written.push(last);
    }
    if (!written.length) return '';
    return this.#tokenizer.decode(written.map(Number), { skip_special_tokens: true }).trim();
  }
}

/** Opens the speech model that ships with JellyMind. Undefined when it is not there. */
export function builtInSpeech(models: string): (() => Promise<LocalRecogniser | undefined>) | undefined {
  const folder = join(models, SPEECH_BUILT_IN.name);
  if (!existsSync(join(folder, SPEECH_BUILT_IN.decoder))) return undefined;
  return () => LocalRecogniser.open(folder, SPEECH_BUILT_IN).catch(() => undefined);
}
