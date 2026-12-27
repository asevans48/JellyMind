/**
 * Scores search and similar titles on the owner's own library, through the real Core, store and
 * model. Fails below the gate. Prints scores, never titles.
 *   pnpm eval:prepare   reads the library (GET only) and writes .eval/trial.json, which stays on this machine
 *   pnpm eval [--postgres] [--words] [weight...]   --words scores full text alone, which has no gate
 * Add real searches in .eval/searches.json: [{ "text": "...", "expect": ["A title", "or another"] }]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN, type Embedder } from '@jellymind/ai';
import { LocalEmbedder } from '@jellymind/ai/local';
import { Core, WORDS_WEIGHT, type IndexItem } from '@jellymind/core';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { PostgresStore } from '../packages/store-postgres/src/index.ts';
import { pglite } from '../packages/store-postgres/test/pglite.ts';

const root = join(import.meta.dirname, '..');
interface Doc { title: string; year: number | null; type: string; genres: string[]; overview: string; people: string[]; groups: string[] }
const { docs, queries } = JSON.parse(readFileSync(join(root, '.eval/trial.json'), 'utf8')) as { docs: Doc[]; queries: { doc: number; text: string }[] };
const items = docs.map((d, i): IndexItem => ({
  id: String(i), type: d.type === 'Series' ? 'Series' : 'Movie', title: d.title, year: d.year ?? undefined, genres: d.genres, tags: [],
  people: d.people, studios: [], overview: d.overview, collections: d.groups,
}));
/** The model is slow and the answers do not change, so each text is only worked out once a run. */
const model = await LocalEmbedder.open(join(root, 'models', BUILT_IN.name), BUILT_IN, { threads: 4 });
const known = new Map<string, number[]>();
const embedder: Embedder = {
  fingerprint: model.fingerprint,
  embed: (texts, kind) => Promise.all(texts.map(async (t) => {
    const k = `${kind}:${t}`;
    const v = known.get(k) ?? (await model.embed([t], kind))[0] ?? [];
    known.set(k, v);
    return v;
  })),
};

type Case = { text: string; want: Set<string> };
const spread = <T>(all: T[], n: number) => all.filter((_, i) => i % Math.max(1, Math.floor(all.length / n)) === 0).slice(0, n);
const same = (title: string) => new Set(items.filter((i) => i.title.toLowerCase() === title.toLowerCase()).map((i) => i.id));
const slip = (s: string) => {
  const at = Math.floor(s.length * 0.6);
  return `${s.slice(0, at)}${s.slice(at + 1)}`;
};
const starring = new Map<string, Set<string>>();
for (const i of items) for (const p of i.people) starring.set(p, (starring.get(p) ?? new Set()).add(i.id));
const sets: Record<string, { cases: Case[]; gate: number; at: number }> = {
  'descriptions, top 5': { at: 5, gate: 0.85, cases: queries.map((q) => ({ text: q.text, want: new Set([String(q.doc)]) })) },
  'exact titles, first': { at: 1, gate: 0.98, cases: spread(items, 80).map((i) => ({ text: i.title, want: same(i.title) })) },
  'titles with a slip, top 3': { at: 3, gate: 0.9, cases: spread(items.filter((i) => i.title.length > 6), 80).map((i) => ({ text: slip(i.title), want: same(i.title) })) },
  'people, first': { at: 1, gate: 0.98, cases: spread([...starring].filter(([p, t]) => t.size > 1 && p.includes(' ')), 40).map(([text, want]) => ({ text, want })) },
};
const own = join(root, '.eval/searches.json');
if (existsSync(own)) {
  sets["the owner's searches, top 5"] = {
    at: 5, gate: 0.8,
    cases: (JSON.parse(readFileSync(own, 'utf8')) as { text: string; expect: string[] }[]).map((s) => ({ text: s.text, want: new Set(s.expect.flatMap((t) => [...same(t)])) })),
  };
}

let failed = false;
const flags = process.argv.slice(2);
const [postgres, wordsOnly] = [flags.includes('--postgres'), flags.includes('--words')];
const weights = flags.filter((f) => !f.startsWith('--')).map(Number);
for (const wordsWeight of weights.length ? weights : [WORDS_WEIGHT]) {
  const store = postgres ? await PostgresStore.open({ db: await pglite() }) : await DuckDbStore.open({ path: ':memory:', ftsExtension: ftsExtensionIn(join(root, 'vendor')) });
  const core = await Core.open({ store, embedders: wordsOnly ? [] : [embedder], wordsWeight });
  await core.put(items);
  await core.settle(items.map((i) => i.id));
  await core.embedded();
  console.log(`\n${postgres ? 'Postgres' : 'DuckDB'}, ${wordsOnly ? 'full text alone' : `full text counts ${wordsWeight}`}`);
  const times: number[] = [];
  for (const [name, { cases, gate, at }] of Object.entries(sets)) {
    let hits = 0;
    let first = 0;
    let gain = 0;
    for (const c of cases) {
      const clock = performance.now();
      const { titles } = await core.search(c.text, { episodes: 0 });
      times.push(performance.now() - clock);
      const rank = titles.findIndex((t) => c.want.has(t.id));
      if (rank >= 0 && rank < at) hits++;
      if (rank === 0) first++;
      if (rank >= 0) gain += 1 / (rank + 1);
    }
    const share = hits / cases.length;
    if (share < gate && !wordsOnly) failed = true;
    console.log(`  ${share < gate ? 'BELOW' : 'ok   '} ${name.padEnd(28)} ${(share * 100).toFixed(0)}% (gate ${gate * 100}%)  first ${((100 * first) / cases.length).toFixed(0)}%  mrr ${(gain / cases.length).toFixed(3)}  of ${cases.length}`);
  }
  let mates = 0;
  let possible = 0;
  for (const i of items.filter((x) => x.collections.length)) {
    const others = items.filter((o) => o.id !== i.id && o.collections.some((c) => i.collections.includes(c)));
    // Core keeps a row from filling with one collection, so three is all there can be.
    possible += Math.min(3, others.length);
    mates += (await core.similar(i.id, 10)).filter((f) => others.some((o) => o.id === f.id)).length;
  }
  console.log(`  similar titles: ${((100 * mates) / (possible || 1)).toFixed(0)}% of the collection mates there is room for`);
  const slow = times.toSorted((a, b) => a - b);
  console.log(`  time without the model: median ${slow[slow.length >> 1]?.toFixed(0)} ms, slowest ${slow.at(-1)?.toFixed(0)} ms`);
  await core.close();
}
const clock = performance.now();
for (const q of queries.slice(0, 20)) await model.embed([q.text], 'query');
console.log(`\nthe model adds ${((performance.now() - clock) / 20).toFixed(0)} ms a search`);
await model.close();
process.exitCode = failed ? 1 : 0;
