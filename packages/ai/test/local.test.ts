import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN, fromPcm, SPEECH_BUILT_IN } from '../src/index.ts';
import { LocalEmbedder } from '../src/local.ts';
import { LocalRecogniser } from '../src/speech-local.ts';

// Loading and running a real model takes far longer on a small machine, such as the ones that run CI.
vi.setConfig({ testTimeout: 120_000 });

const folder = join(import.meta.dirname, '../../../models', BUILT_IN.name);

describe.skipIf(!existsSync(folder))('the built-in model (needs `pnpm model`)', () => {
  it('matches a description to the right plot without shared words', async () => {
    const e = await LocalEmbedder.open(folder, BUILT_IN);
    const plots = [
      'A crew of thieves plans to empty a casino vault in one night.',
      'Two strangers fall in love on a train through Austria.',
      'An astronaut is stranded alone on a distant planet.',
    ];
    const docs = await e.embed(plots, 'document');
    const best = async (q: string) => {
      const [v = []] = await e.embed([q], 'query');
      const scores = docs.map((d) => d.reduce((s, x, i) => s + x * (v[i] ?? 0), 0));
      return scores.indexOf(Math.max(...scores));
    };
    expect(await best('robbery gone wrong')).toBe(0);
    expect(await best('romantic european trip')).toBe(1);
    expect(await best('lost in space')).toBe(2);
    expect(docs[0]).toHaveLength(BUILT_IN.dimensions);
    expect(Math.hypot(...(docs[0] ?? []))).toBeCloseTo(1, 5);
    // The same text gives the same vector whatever else is embedded with it.
    expect((await e.embed([plots[2] ?? ''], 'document'))[0]).toEqual(docs[2]);
    // Far longer than the model reads.
    expect((await e.embed(['space '.repeat(5000)], 'document'))[0]).toHaveLength(BUILT_IN.dimensions);
    await e.close();
  });
});

const speech = join(import.meta.dirname, '../../../models', SPEECH_BUILT_IN.name);
describe.skipIf(!existsSync(speech))('the built-in speech model (needs `pnpm model`)', () => {
  it('stays quiet for silence, and stops by itself on a sound that is not speech', async () => {
    const r = await LocalRecogniser.open(speech, SPEECH_BUILT_IN);
    expect(await r.transcribe(new Float32Array(16_000))).toBe('');
    expect((await r.transcribe(Float32Array.from({ length: 32_000 }, (_, i) => 0.3 * Math.sin(i / 10)))).length).toBeLessThan(120);
    await r.close();
  });
  it.skipIf(process.platform !== 'darwin')('writes down a spoken sentence', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'jellymind-say-')), 'a.wav');
    execFileSync('say', ['-v', 'Samantha', '-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', 'Something funny for tonight']);
    const wav = readFileSync(file);
    const r = await LocalRecogniser.open(speech, SPEECH_BUILT_IN);
    expect((await r.transcribe(fromPcm(wav.subarray(wav.indexOf('data') + 8)))).toLowerCase()).toContain('something funny for tonight');
    await r.close();
  });
});
