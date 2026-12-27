import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN } from '../src/index.ts';
import { LocalEmbedder } from '../src/local.ts';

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
