import { execFile, fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { stopServer } from '../../src/control.ts';
import { cleanEnvironment, onlyLoopback } from './loopback.ts';
import type { Service } from './services.ts';

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function freePort(): Promise<number> {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address() as AddressInfo;
  s.close();
  await once(s, 'close');
  return port;
}

export interface Started { url: string; ask<T>(): Promise<T>; stop(): Promise<void> }
export async function startService(what: Service): Promise<Started> {
  const child = fork(join(import.meta.dirname, 'services.ts'), [JSON.stringify(what)], { env: cleanEnvironment() as NodeJS.ProcessEnv });
  const said = async <T>() => {
    const over = new AbortController();
    try {
      return await Promise.race([
        once(child, 'message', { signal: over.signal }).then(([m]) => m as T),
        once(child, 'exit', { signal: over.signal }).then(() => Promise.reject(new Error(`The stand-in for ${what.kind} ended`))),
      ]);
    } finally {
      over.abort();
    }
  };
  const { url } = await said<{ url: string }>();
  return {
    url: onlyLoopback(url),
    ask: () => {
      child.send('ask');
      return said();
    },
    stop: async () => {
      if (child.exitCode !== null || child.signalCode) return;
      child.kill('SIGKILL');
      await once(child, 'exit');
    },
  };
}

/** What the system says about a process: bytes in memory, and seconds of processor time where it is told finely enough. */
async function measured(pid: number): Promise<{ memory: number; processor?: number } | undefined> {
  if (process.platform === 'win32') return undefined;
  try {
    const { stdout } = await promisify(execFile)('ps', ['-o', 'rss=,time=', '-p', String(pid)]);
    const [rss = '', time = ''] = stdout.trim().split(/\s+/);
    // Whole seconds on Linux, hundredths on a Mac.
    const [days, clock = ''] = time.includes('-') ? time.split('-') : ['0', time];
    return { memory: Number(rss) * 1024, processor: Number(days) * 86_400 + clock.split(':').reduce((s, x) => s * 60 + Number(x), 0) };
  } catch {
    return undefined;
  }
}

/** The server as its owner starts it: plain node and a settings file. */
export class ServerProcess {
  readonly child: ChildProcess;
  readonly #folder: string;
  readonly started = performance.now();
  readonly exit: Promise<number | null>;
  readonly lines: { at: number; text: string }[] = [];
  peak = 0;
  /** At the last look. */
  memory = 0;
  processor: number | undefined;
  readonly #sampling: NodeJS.Timeout;

  constructor(folder: string, small: string[] | undefined) {
    this.#folder = folder;
    const main = [join(import.meta.dirname, '../../src/main.ts'), '--settings', join(folder, 'settings.env')];
    const [command = '', ...args] = small ? [...small, process.execPath, '--import', join(import.meta.dirname, 'small-machine.ts'), ...main] : [process.execPath, ...main];
    this.child = spawn(command, args, { env: cleanEnvironment() as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    this.exit = new Promise((done) => this.child.once('exit', done));
    for (const out of [this.child.stdout, this.child.stderr]) out?.on('data', (d: Buffer) => {
      for (const text of d.toString().split('\n').filter(Boolean)) this.lines.push({ at: performance.now(), text });
    });
    this.#sampling = setInterval(() => void this.sample(), 500);
    void this.exit.then(() => clearInterval(this.#sampling));
  }
  get log(): string {
    return this.lines.map((l) => l.text).join('\n');
  }
  async sample(): Promise<void> {
    const now = this.child.pid === undefined ? undefined : await measured(this.child.pid);
    if (!now?.memory) return;
    this.memory = now.memory;
    this.peak = Math.max(this.peak, now.memory);
    this.processor = now.processor;
  }
  async until(what: string, f: () => boolean | Promise<boolean>, seconds: number, everyMs = 250): Promise<void> {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(everyMs)) {
      if (await f()) return;
      if (this.child.exitCode !== null || this.child.signalCode) break;
    }
    throw new Error(`Waited in vain until ${what}\n${this.log}`);
  }
  /** As the owner does: Ctrl+C or a service manager's signal, and on Windows `manage.ts stop`. */
  async stop(): Promise<number | null> {
    if (process.platform === 'win32') await stopServer(this.#folder);
    else this.child.kill('SIGTERM');
    return this.exit;
  }
  kill(): void {
    this.child.kill('SIGKILL');
  }
  /** Whatever happened. */
  async end(): Promise<void> {
    if (this.child.exitCode === null && !this.child.signalCode) this.child.kill('SIGKILL');
    await this.exit;
  }
}
