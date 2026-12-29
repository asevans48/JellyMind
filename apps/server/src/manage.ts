/**
 * Looks after a JellyMind server on this computer.
 *   node apps/server/src/manage.ts setup             makes the settings files to fill in
 *   node apps/server/src/manage.ts install           starts the server now and with Windows (as administrator)
 *   node apps/server/src/manage.ts stop              stops it, and leaves it stopped
 *   node apps/server/src/manage.ts start             starts it again
 *   node apps/server/src/manage.ts remove            takes it out of Windows; settings and database stay
 *   node apps/server/src/manage.ts restore [copy]    lists the copies of the database, or goes back to one
 * All take --settings <file>. install and remove take --print, which shows what they would do and does nothing.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runningIn, stopServer } from './control.ts';
import { copiesIn } from './copies.ts';
import { isLoopback } from './address.ts';
import { defaultSettingsFile, pathsIn, readSettings, SettingsError, settingsFrom, writeTemplates } from './settings.ts';
import { powershell, powershellArgs, scripts, TASK, taskXml, type Shell } from './task.ts';

export interface Machine {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  shell: Shell;
  say: (line: string) => void;
  /** How long to wait for the server to answer once it is installed or started. */
  waitMs: number;
}
const here: Machine = { platform: process.platform, env: process.env, shell: powershell, say: (line) => console.log(line), waitMs: 90_000 };
const inUrl = (host: string) => (host.includes(':') ? `[${host}]` : host);
const main = join(import.meta.dirname, 'main.ts');
const ONLY_WINDOWS = 'Starting with the machine is only made for Windows so far. Here, run apps/server/src/main.ts from whatever starts programs on this system';

export async function manage(args: string[], machine: Machine = here): Promise<void> {
  const { platform, env, shell, say, waitMs } = machine;
  const { values: options, positionals: [command, ...rest] } = parseArgs({ args, allowPositionals: true, options: { settings: { type: 'string' }, print: { type: 'boolean' } } });
  const settings = resolve(options.settings ?? defaultSettingsFile(env));
  const folder = dirname(settings);
  const windows = platform === 'win32';
  /** Only the files count: a task that starts with the machine sees no more. */
  const read = () => readSettings({}, settings);
  const asAdministrator = async (): Promise<string> => {
    const [user = '', admin] = (await shell(scripts.who)).split(/\r?\n/);
    if (admin?.trim() !== 'True') throw new Error('This needs an administrator. Right-click Start, choose "Terminal (Admin)", and run it again there');
    return user.trim();
  };
  const answers = async (host: string, port: number): Promise<void> => {
    const at = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : inUrl(host);
    for (const end = Date.now() + waitMs; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
      const ok = await fetch(`http://${at}:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok) return say(`JellyMind is running and answers on port ${port}. Its log is ${join(folder, 'logs', 'server.log')}`);
    }
    throw new Error(`JellyMind does not answer on port ${port} yet. The end of ${join(folder, 'logs', 'server.log')} says why`);
  };
  /** Keeps the task from starting it again, then stops it properly. */
  const stop = async (): Promise<void> => {
    if (windows) {
      // Without those rights the task cannot be seen, and would start the server again.
      if (runningIn(folder)?.service || existsSync(join(folder, 'task.xml'))) await asAdministrator();
      await shell(scripts.hold);
    }
    const how = await stopServer(folder);
    if (how === 'still running') throw new Error('JellyMind did not stop within a minute. Run this again to end it at once');
    say({ 'not running': 'JellyMind is not running', stopped: 'JellyMind has stopped', 'cut off': 'JellyMind was ended before it could close everything. Nothing that was saved is lost' }[how]);
  };

  switch (command) {
    case 'setup': {
      for (const { file, made } of writeTemplates(settings)) say(made ? `Made ${file}` : `Left ${file} as it is`);
      return say('Fill in both, and then start the server');
    }
    case 'install': {
      if (!windows && !options.print) throw new Error(ONLY_WINDOWS);
      const { host, port } = settingsFrom(read());
      const file = join(folder, 'task.xml');
      const task = (user: string) => taskXml({ node: process.execPath, main, settings, user });
      const script = scripts.install({ file, node: process.execPath, port: isLoopback(`http://${inUrl(host)}`) ? undefined : port });
      if (options.print) return say(`${file} would be:\n${task('(your account)')}\nPowerShell would run:\n${powershellArgs(script).at(-1)}`);
      const user = await asAdministrator();
      if (runningIn(folder)) await stop();
      writeFileSync(file, task(user));
      await shell(script);
      say(`Installed as the scheduled task "${TASK}". It starts with Windows, also before anyone signs in`);
      return answers(host, port);
    }
    case 'remove': {
      if (options.print) return say(`PowerShell would run:\n${powershellArgs(scripts.remove).at(-1)}`);
      if (!windows) throw new Error(ONLY_WINDOWS);
      await asAdministrator();
      await stop();
      await shell(scripts.remove);
      rmSync(join(folder, 'task.xml'), { force: true });
      return say(`Removed. The settings, the database and its copies are still in ${folder}`);
    }
    case 'start': {
      if (!windows) throw new Error(ONLY_WINDOWS);
      const { host, port } = settingsFrom(read());
      await asAdministrator();
      await shell(scripts.start);
      return answers(host, port);
    }
    case 'stop':
      return stop();
    case 'restore':
      return restore(rest[0], { folder, ...pathsIn(read()), say });
    default:
      throw new Error('Say what to do: setup, install, start, stop, restore or remove');
  }
}

async function restore(wanted: string | undefined, { folder, index, copies, say }: { folder: string; index: string; copies: string; say: (line: string) => void }): Promise<void> {
  const all = copiesIn(copies);
  if (!all.length) throw new Error(`There are no copies in ${copies}`);
  if (!wanted) {
    for (const { name, at } of all) say(`${name}   made ${at.toLocaleString()}`);
    return say('To go back to one: stop the server, then run restore with its name, or with "newest"');
  }
  const copy = wanted === 'newest' ? all[0] : all.find((c) => c.name === wanted);
  if (!copy) throw new Error(`There is no copy called ${wanted} in ${copies}`);
  const { checkFile, isInUse } = await import('@jellymind/store-duckdb');
  if (runningIn(folder)) throw new Error('JellyMind is running. Stop it first');
  await checkFile(copy.path).catch((e: Error) => {
    throw new Error(`That copy cannot be used, so nothing was changed: ${e.message}`, { cause: e });
  });
  if (existsSync(index)) {
    // It may well be damaged, which is no reason to stop. In use is.
    await checkFile(index).catch((e: unknown) => {
      if (isInUse(e)) throw new Error('The database is in use. Stop JellyMind first', { cause: e });
    });
  }
  mkdirSync(dirname(index), { recursive: true });
  // Complete before anything is moved, so that a full disk changes nothing.
  const part = `${index}.part`;
  copyFileSync(copy.path, part);
  const aside = `${index.replace(/\.duckdb$/, '')}-before-restore-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.duckdb`;
  // The newest changes are in the second file. Beside another database they would do harm, so it goes first.
  for (const end of ['.wal', '']) if (existsSync(`${index}${end}`)) renameSync(`${index}${end}`, `${aside}${end}`);
  renameSync(part, index);
  say(`The database is now ${copy.name}. The one before it is kept as ${aside}. Start the server again`);
}

if (import.meta.main) {
  manage(process.argv.slice(2)).catch((e: unknown) => {
    for (const line of e instanceof SettingsError ? e.problems : [(e as Error).message]) console.error(line);
    process.exitCode = 1;
  });
}
