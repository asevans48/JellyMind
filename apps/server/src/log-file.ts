import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { format } from 'node:util';

const MOST_BYTES = 2 * 1024 * 1024;
const OLDER = 3;

/** Adds lines to a file. A full one becomes `<file>.1`, and the oldest of a few such is dropped. */
export function lineWriter(file: string, most = MOST_BYTES, now: () => Date = () => new Date()): (line: string) => void {
  mkdirSync(dirname(file), { recursive: true });
  return (line) => {
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= most) {
        for (let n = OLDER; n > 0; n--) {
          const from = n === 1 ? file : `${file}.${n - 1}`;
          if (statSync(from, { throwIfNoEntry: false })) renameSync(from, `${file}.${n}`);
        }
      }
    } catch {
      // Somebody has it open, which Windows takes as a reason. The next line tries again.
    }
    try {
      appendFileSync(file, `${now().toISOString()} ${line}\n`);
    } catch {
      // A full disk is no reason to stop answering.
    }
  };
}

/** Everything the server would say on a screen goes to the file, for when there is no screen. */
export function logToFile(file: string): void {
  const write = lineWriter(file);
  const say = (...args: unknown[]) => write(format(...args));
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) console[level] = say;
  process.on('uncaughtExceptionMonitor', (e) => write(`JellyMind stopped because of an error: ${e.stack ?? e.message}`));
}
