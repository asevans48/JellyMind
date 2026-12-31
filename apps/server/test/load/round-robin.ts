import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onlyLoopback } from './loopback.ts';

/** The simplest load balancer there is: each request goes to the next server, whoever asks. Nobody stays with one. */
export class RoundRobin {
  readonly #server: Server;
  #targets: string[] = [];
  #turn = 0;
  /** How many requests each one got. */
  readonly sent = new Map<string, number>();
  url = '';

  constructor() {
    this.#server = createServer((req, res) => this.#pass(req, res));
  }
  async start(): Promise<this> {
    this.#server.listen(0, '127.0.0.1');
    await once(this.#server, 'listening');
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }
  add(target: string): void {
    this.#targets.push(onlyLoopback(target));
  }
  /** It gets no new requests. Those it has go on. */
  takeOut(target: string): void {
    this.#targets = this.#targets.filter((t) => t !== target);
  }
  #pass(req: IncomingMessage, res: ServerResponse, tried = 0): void {
    const target = this.#targets[this.#turn++ % this.#targets.length];
    if (!target) return void res.writeHead(502).end(JSON.stringify({ problem: 'The balancer has no server left' }));
    const { hostname, port } = new URL(target);
    // A connection for each request, so that none is caught on one that the server is just closing.
    const out = request({ hostname, port, path: req.url, method: req.method, headers: { ...req.headers, connection: 'close' }, agent: false });
    out.once('response', (back) => {
      this.sent.set(target, (this.sent.get(target) ?? 0) + 1);
      res.writeHead(back.statusCode ?? 502, back.headers);
      back.pipe(res);
      back.once('error', () => res.destroy());
    });
    // Sent only once somebody is there, so that a request nobody took can go to the next one.
    out.once('socket', (s) => s.once('connect', () => req.pipe(out)));
    out.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED' && tried + 1 < this.#targets.length) return this.#pass(req, res, tried + 1);
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ problem: `The balancer got no answer from ${target}: ${e.code ?? e.message}` }));
    });
    res.once('close', () => res.writableFinished || out.destroy());
  }
  async stop(): Promise<void> {
    if (!this.#server.listening) return;
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, 'close');
  }
}
