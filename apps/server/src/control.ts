import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * How another process asks the server to stop. Windows has no signal for that: what is called SIGTERM there ends a
 * process at once. So the request is a file in the server's folder, which only those who may change its settings can make.
 */
const STOP = 'stop-request';
/** There while the server runs. One that is left over is from a server that was cut off. */
const RUNNING = 'running.json';
const LOOK_MS = 1000;

export interface Info { pid: number; /** Started by the task that starts with the machine. */ service: boolean }

/** The server's side. */
export class Control {
  readonly #folder: string;
  readonly #info: Info;
  readonly #timer: NodeJS.Timeout;
  constructor(folder: string, service: boolean, stop: () => void) {
    this.#folder = folder;
    this.#info = { pid: process.pid, service };
    rmSync(join(folder, STOP), { force: true });
    this.#say();
    this.#timer = setInterval(() => {
      // A second server that could not start may have taken it away.
      if (!existsSync(join(folder, RUNNING))) this.#say();
      if (!existsSync(join(folder, STOP))) return;
      // Taken away, so that a second request is seen as one.
      rmSync(join(folder, STOP), { force: true });
      stop();
    }, LOOK_MS);
  }
  #say(): void {
    writeFileSync(join(this.#folder, RUNNING), JSON.stringify(this.#info));
  }
  /** Everything is closed. */
  done(): void {
    clearInterval(this.#timer);
    if (readInfo(this.#folder)?.pid === process.pid) rmSync(join(this.#folder, RUNNING), { force: true });
  }
}

function readInfo(folder: string): Info | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, RUNNING), 'utf8')) as Info;
  } catch {
    return undefined;
  }
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // It is there, and belongs to somebody else.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
/** The server that uses this folder, if it is running. */
export function runningIn(folder: string): Info | undefined {
  const info = readInfo(folder);
  return info && isAlive(info.pid) ? info : undefined;
}

export type Stopped = 'not running' | 'stopped' | 'cut off' | 'still running';
/** Asks the server to stop and waits for it. */
export async function stopServer(folder: string, waitMs = 60_000): Promise<Stopped> {
  const info = runningIn(folder);
  if (!info) return 'not running';
  writeFileSync(join(folder, STOP), '');
  for (const end = Date.now() + waitMs; Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 200));
    if (isAlive(info.pid)) continue;
    rmSync(join(folder, STOP), { force: true });
    return existsSync(join(folder, RUNNING)) ? 'cut off' : 'stopped';
  }
  return 'still running';
}
