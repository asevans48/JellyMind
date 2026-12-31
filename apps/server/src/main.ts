/**
 * The JellyMind server: one index for every device.
 *   node apps/server/src/main.ts [--settings <file>] [--service]
 * Settings come from the environment, or from settings.env and secrets.env (see settings.ts). `--service` is for the
 * task that starts with the machine: what is said goes to a log file beside the settings.
 */
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { builtInSpeechBeside, closeModels, openBuiltInBeside } from '@jellymind/ai/beside';
import { Control } from './control.ts';
import { logToFile } from './log-file.ts';
import { run } from './run.ts';
import { defaultSettingsFile, readSettings, SettingsError, settingsFrom } from './settings.ts';

const root = join(import.meta.dirname, '../../..');
const log = (line: string) => console.log(line);
let control: Control | undefined;
try {
  const { values: { settings: named, service = false } } = parseArgs({ options: { settings: { type: 'string' }, service: { type: 'boolean' } } });
  // First of all, so that a mistake in the settings is in the log too.
  if (service) logToFile(join(dirname(named ?? defaultSettingsFile()), 'logs', 'server.log'));
  const { config, host, port, role, index, copies, jellyfinForApps, folder, warnings } = settingsFrom(readSettings(process.env, named));
  for (const w of warnings) log(w);

  const starting = run({
    config, host, port, role, file: index, copies, jellyfinForApps, vendor: join(root, 'vendor'), builtIn: () => openBuiltInBeside(join(root, 'models')), speech: builtInSpeechBeside(join(root, 'models')), log,
  });
  let stopping = false;
  /** Asked twice, it does not wait. */
  const stop = (waitMs?: number) => {
    if (stopping) process.exit(1);
    stopping = true;
    log('JellyMind is stopping');
    starting.then((running) => running.close(waitMs)).then(closeModels).then(() => {
      control?.done();
      log('JellyMind has stopped');
      process.exit(0);
    }, () => process.exit(1));
  };
  process.on('SIGINT', () => stop());
  process.on('SIGTERM', () => stop());
  if (process.platform === 'win32') {
    process.on('SIGBREAK', () => stop());
    // The window was closed. Windows ends the process a few seconds later, whatever it is doing.
    process.on('SIGHUP', () => stop(2000));
  }
  if (folder) control = new Control(folder, service, () => stop());
  const running = await starting;
  const does = role === 'api' ? '. It answers requests, and another process does the background work' : role === 'worker' ? '. It only does the background work' : '';
  log(`JellyMind is listening on ${running.url}, with the index in ${config.databaseUrl ? 'Postgres' : 'a file'}${does}`);
} catch (e) {
  // The message only. The rest of an HTTP error holds the request, with its key.
  for (const line of e instanceof SettingsError ? e.problems : [(e as Error).message]) console.error(`JellyMind did not start: ${line}`);
  control?.done();
  await closeModels();
  process.exit(1);
}
