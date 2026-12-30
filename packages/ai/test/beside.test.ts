import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { builtInSpeechBeside, openBuiltInBeside } from '../src/beside.ts';
import { BUILT_IN } from '../src/index.ts';
import { openBuiltIn } from '../src/local.ts';

vi.setConfig({ testTimeout: 120_000 });
const models = join(import.meta.dirname, '../../../models');

/** The longest this thread stood still during the work, and how long the work took. */
async function heldUp(work: () => Promise<unknown>): Promise<{ longest: number; took: number }> {
  const from = performance.now();
  let last = from;
  let longest = 0;
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 1);
  await work();
  clearInterval(timer);
  return { longest: Math.max(longest, performance.now() - last), took: performance.now() - from };
}

describe.skipIf(!existsSync(join(models, BUILT_IN.name)))('the built-in models in threads of their own (needs `pnpm model`)', () => {
  it('gives the same vectors, and everything else goes on meanwhile', async () => {
    const [here, beside] = [await openBuiltIn(models), await openBuiltInBeside(models)];
    if (!here || !beside) throw new Error('The model did not open');
    expect(beside.fingerprint).toBe(here.fingerprint);
    expect(await beside.embed(['a heist in space'], 'query')).toEqual(await here.embed(['a heist in space'], 'query'));

    // As long as the model reads, so that one takes a while on any machine.
    const long = 'space '.repeat(5000);
    await beside.embed([long], 'document');
    const { longest, took } = await heldUp(() => beside.embed([long, long, long, long], 'document'));
    // On this thread, the longest stop would be at least one text: a quarter.
    expect(longest).toBeLessThan(took / 8);
    await beside.close();
  });
  it('lets go of what nobody waits for any more, and says so when the thread has ended', async () => {
    const model = await openBuiltInBeside(models);
    if (!model) throw new Error('The model did not open');
    const stop = new AbortController();
    const long = 'space '.repeat(5000);
    const given = model.embed([long, long, long, long], 'document', stop.signal);
    stop.abort();
    await expect(given).rejects.toThrow(/abort/i);
    expect(await model.embed(['after that'], 'query')).toHaveLength(1);
    const cut = model.embed([long, long], 'document');
    await Promise.all([expect(cut).rejects.toThrow('has stopped'), model.close()]);
    await expect(model.embed(['too late'], 'query')).rejects.toThrow('has stopped');
  });
  it('lets the process end properly in the middle of its work', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'jellymind-ends-')), 'ends.mjs');
    writeFileSync(file, `import { closeModels, openBuiltInBeside } from ${JSON.stringify(new URL('../src/beside.ts', import.meta.url).href)};
      const model = await openBuiltInBeside(${JSON.stringify(models)});
      model.embed(Array(50).fill('space '.repeat(5000)), 'document').catch(() => {});
      setTimeout(() => closeModels().then(() => { console.log('ended'); process.exit(0); }), 100);`);
    const { status, stdout, stderr } = spawnSync(process.execPath, [file], { encoding: 'utf8' });
    // On some machines the model's library warns about hardware it looked for. That is not this program failing.
    const said = stderr.split('\n').filter((line) => line.trim() && !line.includes('[W:onnxruntime')).join('\n');
    expect({ status, stdout: stdout.trim(), stderr: said }).toEqual({ status: 0, stdout: 'ended', stderr: '' });
  });
  it('hears silence as silence', async () => {
    const speech = await builtInSpeechBeside(models)?.();
    expect(await speech?.transcribe(new Float32Array(16_000))).toBe('');
    await speech?.close();
  });
});

it('is undefined when there is no model', async () => {
  expect(await openBuiltInBeside('/nowhere')).toBeUndefined();
  expect(builtInSpeechBeside('/nowhere')).toBeUndefined();
});
