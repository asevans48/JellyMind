import type { AiConfig } from '@jellymind/contracts';
import { z } from 'zod';
import { LONGEST_SECONDS, SAMPLE_RATE, toWav, type Recogniser } from './speech.ts';
import { AiError, type AiProvider, type ChatJsonRequest } from './provider.ts';

const ModelsReply = z.object({ data: z.array(z.object({ id: z.string() })) });
const EmbeddingsReply = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});
const SpeechReply = z.object({ text: z.string() });
const ChatReply = z.object({
  choices: z
    .array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) }))
    .min(1),
});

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

  async #call<T>(route: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal): Promise<T> {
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
      throw new AiError('network', timeout.aborted ? `${route} timed out` : `${route} could not be reached`);
    }
    if (!response.ok) throw new AiError('http', `${route} returned ${response.status}`, response.status);
    const parsed = schema.safeParse(reply);
    if (!parsed.success) throw new AiError('bad-reply', `${route} returned an unexpected shape`);
    return parsed.data;
  }

  async listModels(): Promise<string[]> {
    return (await this.#call('/models', ModelsReply)).data.map((m) => m.id);
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    const { embeddings } = this.#config;
    if (!embeddings) throw new AiError('not-configured', 'No embeddings model is configured');
    if (texts.length === 0) return [];
    const { data } = await this.#call(
      '/embeddings',
      EmbeddingsReply,
      { model: embeddings.model, input: texts, dimensions: embeddings.dimensions, encoding_format: 'float' },
      signal,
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
      transcribe: async (audio, signal) => {
        const form = new FormData();
        form.set('model', stt.model);
        form.set('response_format', 'json');
        form.set('file', new Blob([toWav(audio.slice(0, LONGEST_SECONDS * SAMPLE_RATE))], { type: 'audio/wav' }), 'speech.wav');
        return (await this.#call('/audio/transcriptions', SpeechReply, form, signal)).text.trim();
      },
    };
  }

  async chatJson<T>(request: ChatJsonRequest<T>): Promise<T> {
    const { llm } = this.#config;
    if (!llm) throw new AiError('not-configured', 'No chat model is configured');
    const { choices } = await this.#call(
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
    );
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
