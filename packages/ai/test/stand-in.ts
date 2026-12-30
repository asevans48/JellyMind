import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StandInOptions {
  /** Works on this many at once and lines the rest up without a word. */
  takes: number;
  /** How long one answer takes. */
  ms?: number;
  /** Instead of `ms`: writes `tokens` for each answer, or as many as were asked for, each at this speed. By how many are running. */
  pace?: { tokens: number; perSecond: readonly number[] };
  tokens?: boolean;
  /** Says 429 instead of lining up, with this `retry-after`. */
  retryAfter?: string;
  headers?: Record<string, string>;
  reply?: (body: string) => unknown;
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** An AI server with a known limit, for tests. */
export class StandIn {
  readonly options: StandInOptions;
  models = ['large'];
  /** Every request to a model, as it was sent. */
  readonly asked: string[] = [];
  running = 0;
  most = 0;
  url = '';
  readonly #line: (() => void)[] = [];
  readonly #server = createServer((req, res) => void (async () => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const send = (status: number, value: unknown, headers = {}) => res.writeHead(status, { ...this.options.headers, ...headers }).end(JSON.stringify(value));
    if (req.url === '/v1/models') return send(200, { data: this.models.map((id) => ({ id })) });
    const { takes, ms = 40, pace, tokens = true, retryAfter, reply } = this.options;
    this.asked.push(body);
    if (this.running >= takes) {
      if (retryAfter) return send(429, {}, { 'Retry-After': retryAfter });
      await new Promise<void>((r) => this.#line.push(r));
    }
    this.running++;
    this.most = Math.max(this.most, this.running);
    const written = pace && Math.min(pace.tokens, (JSON.parse(body) as { max_tokens?: number }).max_tokens ?? Infinity);
    if (pace && written) await this.#write(written, pace.perSecond);
    else await wait(ms);
    this.running--;
    this.#line.shift()?.();
    if (req.url === '/v1/embeddings') return send(200, { data: (JSON.parse(body) as { input: string[] }).input.map((_, index) => ({ index, embedding: [3, 4] })) });
    return send(200, { choices: [{ message: { content: JSON.stringify(reply?.(body) ?? {}) } }], ...(tokens ? { usage: { completion_tokens: written ?? 20 }, timings: { predicted_per_second: 80 } } : {}) });
  })().catch(() => res.destroy()));

  constructor(options: StandInOptions) {
    this.options = options;
  }
  async #write(tokens: number, perSecond: readonly number[]): Promise<void> {
    let at = performance.now();
    for (let left = tokens; left > 0; ) {
      const speed = perSecond[Math.min(this.running, perSecond.length) - 1] ?? 1;
      await wait(Math.min(20, (left / speed) * 1000));
      const now = performance.now();
      left -= (speed * (now - at)) / 1000;
      at = now;
    }
  }
  async start(): Promise<this> {
    await new Promise<void>((r) => this.#server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }
  stop(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }
}
