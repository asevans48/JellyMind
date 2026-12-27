/** The JellyMind server: one index for every device. Settings come from the environment. */
import { join } from 'node:path';
import { openBuiltIn } from '@jellymind/ai/local';
import { builtInSpeech } from '@jellymind/ai/speech-local';
import { loadConfig } from '@jellymind/contracts';
import { run } from './run.ts';

const root = join(import.meta.dirname, '../../..');
const env = process.env;
const log = (line: string) => console.log(line);
try {
  const config = loadConfig(env);
  if (!config.jellyfin.apiKey) throw new Error('Set JELLYMIND_JELLYFIN_API_KEY, which the server reads the library with');
  for (const w of config.warnings) log(w);
  const running = await run({
    config, host: env['JELLYMIND_SERVER_HOST'] || '127.0.0.1', port: Number(env['JELLYMIND_SERVER_PORT'] || 8765),
    file: env['JELLYMIND_INDEX_FILE'] || join(root, 'data/jellymind.duckdb'), vendor: join(root, 'vendor'), builtIn: () => openBuiltIn(join(root, 'models')), speech: builtInSpeech(join(root, 'models')), log,
  });
  log(`JellyMind is listening on ${running.url}, with the index in ${config.databaseUrl ? 'Postgres' : 'a file'}`);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1);
      stopping = true;
      void running.close().then(() => process.exit(0), () => process.exit(1));
    });
  }
} catch (e) {
  // The message only. The rest of an HTTP error holds the request, with its key.
  console.error(`JellyMind did not start: ${(e as Error).message}`);
  process.exit(1);
}
