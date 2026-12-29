import { createHash } from 'node:crypto';
import type { AiConfig } from '@jellymind/contracts';
import { z } from 'zod';
import { LONGEST_SECONDS, SAMPLE_RATE, toWav, type Recogniser } from './speech.ts';
import { AiError, type AiProvider, type ChatJsonRequest } from './provider.ts';
import { isPrivate, pauseIn, type Answer, type Resource, type Seen } from './resource.ts';

const ModelsReply = z.object({ data: z.array(z.object({ id: z.string() })) });
const EmbeddingsReply = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});
const SpeechReply = z.object({ text: z.string() });
const ChatReply = z.object({
  choices: z
    .array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) }))
    .min(1),
  // Not every server counts, and a strange count is no reason to throw the answer away.
  usage: z.object({ completion_tokens: z.number().nonnegative() }).optional().catch(undefined),
});

function speechForm(model: string, audio: Float32Array): FormData {
  const form = new FormData();
  form.set('model', model);
  form.set('response_format', 'json');
  form.set('file', new Blob([toWav(audio)], { type: 'audio/wav' }), 'speech.wav');
  return form;
}

/** Any server with OpenAI-style routes, such as LiteLLM. Calls no administration routes. */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly #config: AiConfig;
  readonly #base: string;
  readonly #timeoutMs: number;

  constructor(config: AiConfig, options: { timeoutMs?: number } = {}) {
    this.#config = config;
    this.#base = config.baseUrl.endsWith('/v1') ? config.baseUrl : `${config.baseUrl}/v1`;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
  }

  async #call<T>(route: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal, seen?: Seen): Promise<T> {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    let response: Response;
    let reply: unknown;
    try {
      response = await fetch(`${this.#base}${route}`, {
        method: body === undefined ? 'GET' : 'POST',
        // A redirect could carry the key to another host.
        redirect: 'error',
        headers: {
          // A form writes its own type, with the mark between its parts.
          ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...(this.#config.apiKey ? { Authorization: `Bearer ${this.#config.apiKey}` } : {}),
        },
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      reply = response.ok ? await response.json() : undefined;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e instanceof SyntaxError) throw new AiError('bad-reply', `${route} did not return JSON`);
      throw new AiError('network', timeout.aborted ? `${route} timed out` : `${route} could not be reached`, undefined, { timedOut: timeout.aborted });
    }
    const pauseMs = pauseIn(response.headers, !response.ok);
    if (!response.ok) throw new AiError('http', `${route} returned ${response.status}`, response.status, { retryMs: pauseMs });
    if (pauseMs !== undefined) seen?.({ pauseMs });
    const parsed = schema.safeParse(reply);
    if (!parsed.success) throw new AiError('bad-reply', `${route} returned an unexpected shape`);
    return parsed.data;
  }

  /** A model on this server, for the queue in front of it. The address is only in the key, and not readable there. */
  resourceFor(job: 'llm' | 'embeddings' | 'speech', model: string): Resource {
    return {
      key: createHash('sha256').update(JSON.stringify([this.#base, model])).digest('hex').slice(0, 24), name: model, job,
      at: isPrivate(this.#base) ? 'own' : 'hosted', set: this.#config.maxParallel,
      probe: (n, signal) => this.#probe(job, model, n, signal), models: () => this.listModels(),
    };
  }
  /** Undefined when no chat model is named. */
  get resource(): Resource | undefined {
    const { llm } = this.#config;
    return llm && this.resourceFor('llm', llm.model);
  }
  /** Something short that says nothing about the library or anybody's requests. */
  async #probe(job: Resource['job'], model: string, n: number, signal: AbortSignal): Promise<Answer> {
    if (job === 'embeddings') {
      await this.#call('/embeddings', EmbeddingsReply, { model, input: Array.from({ length: 8 }, (_, i) => `This is short text number ${n * 8 + i}.`), encoding_format: 'float' }, signal);
      return {};
    }
    if (job === 'speech') {
      await this.#call('/audio/transcriptions', SpeechReply, speechForm(model, Float32Array.from({ length: SAMPLE_RATE * 2 }, (_, i) => 0.2 * Math.sin(i / 10))), signal);
      return {};
    }
    // Another number each time, so a server that remembers answers has to work.
    const content = `Count from ${n * 10 + 1} to ${n * 10 + 10}. Numbers only.`;
    const { usage } = await this.#call('/chat/completions', ChatReply, { model, temperature: 0, max_tokens: 16, messages: [{ role: 'user', content }] }, signal);
    return { tokens: usage?.completion_tokens };
  }

  async listModels(): Promise<string[]> {
    return (await this.#call('/models', ModelsReply)).data.map((m) => m.id);
  }

  async embed(texts: readonly string[], signal?: AbortSignal, seen?: Seen): Promise<number[][]> {
    const { embeddings } = this.#config;
    if (!embeddings) throw new AiError('not-configured', 'No embeddings model is configured');
    if (texts.length === 0) return [];
    const { data } = await this.#call(
      '/embeddings',
      EmbeddingsReply,
      { model: embeddings.model, input: texts, dimensions: embeddings.dimensions, encoding_format: 'float' },
      signal,
      seen,
    );
    const vectors = data.toSorted((a, b) => a.index - b.index);
    if (vectors.length !== texts.length || vectors.some((v, i) => v.index !== i)) {
      throw new AiError('bad-reply', '/embeddings did not return one vector per input');
    }
    const size = embeddings.dimensions ?? vectors[0]?.embedding.length;
    if (vectors.some((v) => v.embedding.length !== size)) {
      throw new AiError('bad-reply', `/embeddings returned a vector that is not ${size} long`);
    }
    return vectors.map((v) => v.embedding);
  }

  /** Undefined when no speech model is named. */
  get recogniser(): Recogniser | undefined {
    const { stt } = this.#config;
    if (!stt) return undefined;
    return {
      name: `server:${stt.model}`,
      resource: this.resourceFor('speech', stt.model),
      transcribe: async (audio, signal, seen) =>
        (await this.#call('/audio/transcriptions', SpeechReply, speechForm(stt.model, audio.slice(0, LONGEST_SECONDS * SAMPLE_RATE)), signal, seen)).text.trim(),
    };
  }

  async chatJson<T>(request: ChatJsonRequest<T>): Promise<T> {
    const { llm } = this.#config;
    if (!llm) throw new AiError('not-configured', 'No chat model is configured');
    const { choices, usage } = await this.#call(
      '/chat/completions',
      ChatReply,
      {
        model: llm.model,
        temperature: 0,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: request.name, strict: true, schema: z.toJSONSchema(request.schema) },
        },
      },
      request.signal,
      request.seen,
    );
    request.seen?.({ tokens: usage?.completion_tokens });
    const choice = choices[0];
    if (choice?.finish_reason === 'length') throw new AiError('bad-reply', 'The reply was cut off');
    let value: unknown;
    try {
      value = JSON.parse(choice?.message.content ?? '');
    } catch {
      throw new AiError('bad-reply', 'The reply was not JSON');
    }
    const parsed = request.schema.safeParse(value);
    if (!parsed.success) {
      const where = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
      throw new AiError('bad-reply', `The reply did not match the schema at: ${where}`);
    }
    return parsed.data;
  }
}
