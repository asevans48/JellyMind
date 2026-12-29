/**
 * How many requests the AI server can take at once: about 20 very short ones for each model JellyMind is set to use.
 * Prints model names and numbers only. Reads the server's own settings, on any system:
 *   node --env-file=.env.local --env-file=secrets/ai-server.env scripts/ai-capacity.ts
 */
import { measure, OpenAiCompatibleProvider, type Resource } from '@jellymind/ai';
import { loadConfig } from '@jellymind/contracts';

try {
  const { ai } = loadConfig({ JELLYMIND_JELLYFIN_URL: 'http://unused', ...process.env });
  if (!ai) throw new Error('Set JELLYMIND_AI_BASE_URL first');
  const provider = new OpenAiCompatibleProvider(ai);
  const used = [provider.resource, ai.embeddings && provider.resourceFor('embeddings', ai.embeddings.model), ai.stt && provider.resourceFor('speech', ai.stt.model)];
  const models = used.filter((r): r is Resource => r !== undefined);
  if (!models.length) console.log('No model on the AI server is set, so there is nothing to measure');
  if (ai.maxParallel) console.log(`JELLYMIND_AI_MAX_PARALLEL is ${ai.maxParallel}, and wins over what is measured here`);
  for (const { name, job, at, probe } of models) {
    if (at === 'hosted') {
      console.log(`${name} (${job}): a hosted service, which is not measured. JellyMind keeps to the limits it sends`);
      continue;
    }
    const result = await measure((n, signal) => (probe as NonNullable<typeof probe>)(n, signal), { signal: AbortSignal.timeout(5 * 60_000) });
    if (!result) {
      console.log(`${name} (${job}): did not answer`);
      process.exitCode = 1;
      continue;
    }
    console.log(`${name} (${job}): takes ${result.limit} at a time`);
    for (const { atOnce, ms, tokens } of result.steps) {
      const together = tokens === undefined ? `${((atOnce * 1000) / ms).toFixed(1)} answers a second together` : `${((tokens * 1000) / ms).toFixed(0)} tokens a second together`;
      console.log(`  ${atOnce} at once: all done after ${(ms / 1000).toFixed(1)} s, ${together}`);
    }
  }
} catch (e) {
  // Settings are named here, and their values are not.
  console.error(`Nothing was measured: ${(e as Error).message}`);
  process.exitCode = 1;
}
