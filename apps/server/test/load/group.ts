import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Role } from '../../src/shift.ts';
import { freePort, ServerProcess, wait } from './process.ts';
import { RoundRobin } from './round-robin.ts';

interface One { at: string; process: ServerProcess }
/** One process for the background work and several that answer, with a balancer before those. To the load test it is one server. */
export class Group {
  readonly #balancer: RoundRobin;
  readonly #worker: One;
  #apis: One[];
  readonly #all: ServerProcess[];
  readonly started: number;
  peak = 0;

  private constructor(balancer: RoundRobin, worker: One, apis: One[], started: number) {
    [this.#balancer, this.#worker, this.#apis, this.#all, this.started] = [balancer, worker, apis, [worker, ...apis].map((o) => o.process), started];
  }
  /** `write` puts the settings of one process in its folder. */
  static async start(folder: string, answering: number, small: string[] | undefined, write: (folder: string, port: number, role: Role) => void): Promise<Group> {
    const started = performance.now();
    const open: One[] = [];
    const balancer = await new RoundRobin().start();
    try {
      for (let i = 0; i <= answering; i++) {
        const [mine, port, role] = [join(folder, `process ${i}`), await freePort(), i ? 'api' as const : 'worker' as const];
        mkdirSync(mine, { recursive: true });
        write(mine, port, role);
        const one = { at: `http://127.0.0.1:${port}`, process: new ServerProcess(mine, small) };
        open.push(one);
        await one.process.until('it answers', () => fetch(`${one.at}/health`).then((r) => r.ok, () => false), 120, 50);
        if (role === 'api') balancer.add(one.at);
      }
    } catch (e) {
      await Promise.all([balancer.stop(), ...open.map((o) => o.process.end())]);
      throw e;
    }
    const [worker, ...apis] = open as [One, ...One[]];
    return new Group(balancer, worker, apis, started);
  }
  get url(): string {
    return this.#balancer.url;
  }
  get lines(): ServerProcess['lines'] {
    return this.#all.flatMap((p) => p.lines);
  }
  get log(): string {
    return this.lines.map((l) => l.text).join('\n');
  }
  get processor(): number | undefined {
    return this.#all.reduce<number | undefined>((sum, p) => (sum === undefined || p.processor === undefined ? undefined : sum + p.processor), 0);
  }
  async sample(): Promise<void> {
    await Promise.all(this.#all.map((p) => p.sample()));
    this.peak = Math.max(this.peak, this.#all.reduce((sum, p) => sum + p.memory, 0));
  }
  async until(what: string, f: () => boolean | Promise<boolean>, seconds: number, everyMs = 250): Promise<void> {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(everyMs)) {
      if (await f()) return;
      if (this.#all.some((p) => p.child.exitCode !== null || p.child.signalCode)) break;
    }
    throw new Error(`Waited in vain until ${what}\n${this.log}`);
  }
  /** Stops one that answers, as for an update: it gets nothing new, and ends what it has. */
  async stopOne(): Promise<number | null> {
    const one = this.#apis.pop();
    if (!one || !this.#apis.length) throw new Error('There has to be one left that answers');
    this.#balancer.takeOut(one.at);
    return one.process.stop();
  }
  async stop(): Promise<number | null> {
    const codes = await Promise.all([this.#worker, ...this.#apis].map((o) => o.process.stop()));
    await this.#balancer.stop();
    return codes.find((c) => c !== 0) ?? 0;
  }
  kill(): void {
    for (const p of this.#all) p.kill();
  }
  async end(): Promise<void> {
    await Promise.all(this.#all.map((p) => p.end()));
    await this.#balancer.stop();
  }
}
