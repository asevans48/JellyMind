/**
 * Which small embeddings model should JellyMind carry? Reads the live library (GET only) and asks the
 * owner's AI server to describe a sample of titles from memory. Prints scores, never titles.
 *
 *   scripts/with-env.sh node spikes/embeddings.ts prepare <folder>
 *   node spikes/embeddings.ts model <name> <folder with models/ and trial.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OpenAiCompatibleProvider, type LocalModel } from '@jellymind/ai';
import { LocalEmbedder } from '@jellymind/ai/local';
import { loadConfig } from '@jellymind/contracts';
import { JellyfinClient } from '@jellymind/jellyfin';
import { z } from 'zod';

const search = 'Represent this sentence for searching relevant passages: ';
const quantized = 'onnx/model_quantized.onnx';
type Candidate = Omit<LocalModel, 'repository' | 'licence' | 'dimensions' | 'files'>;
const MODELS: Record<string, Candidate> = {
  bge: { name: 'bge-small-en-v1.5', revision: 'ea104dacec', file: quantized, pooling: 'first', queryPrefix: search, documentPrefix: '', maxTokens: 512 },
  arctic: { name: 'snowflake-arctic-embed-s', revision: 'e596f50746', file: quantized, pooling: 'first', queryPrefix: search, documentPrefix: '', maxTokens: 512 },
  e5: { name: 'multilingual-e5-small', revision: '761b726dd3', file: quantized, pooling: 'mean', queryPrefix: 'query: ', documentPrefix: 'passage: ', maxTokens: 512 },
  granite: { name: 'granite-embedding-small-english-r2', revision: '1dc7835ba0', file: quantized, pooling: 'first', queryPrefix: '', documentPrefix: '', maxTokens: 512 },
  bgebase: { name: 'bge-base-en-v1.5', revision: 'main', file: quantized, pooling: 'first', queryPrefix: search, documentPrefix: '', maxTokens: 512 },
  nomic: { name: 'nomic-embed-text-v1.5', revision: 'main', file: quantized, pooling: 'mean', queryPrefix: 'search_query: ', documentPrefix: 'search_document: ', maxTokens: 512 },
  granitebase: { name: 'granite-embedding-english-r2', revision: 'main', file: quantized, pooling: 'first', queryPrefix: '', documentPrefix: '', maxTokens: 512 },
  gte: { name: 'gte-base-en-v1.5', revision: 'main', file: quantized, pooling: 'first', queryPrefix: '', documentPrefix: '', maxTokens: 512 },
  gemma: { name: 'embeddinggemma-300m', revision: '5090578d95', file: 'onnx/model_q4.onnx', pooling: 'sentence', queryPrefix: 'task: search result | query: ', documentPrefix: 'title: none | text: ', maxTokens: 512 },
};

interface Doc { title: string; year: number | null; type: string; genres: string[]; overview: string; people: string[]; groups: string[] }
interface Trial { docs: Doc[]; queries: { doc: number; text: string }[] }
const [, , mode = '', a = '', b = ''] = process.argv;

async function prepare(folder: string): Promise<void> {
  const { jellyfin, ai } = loadConfig(process.env);
  if (!jellyfin.readOnly || !ai) throw new Error('Needs read-only mode and an AI server');
  const client = new JellyfinClient(jellyfin, { deviceId: 'jellymind-spike', deviceName: 'JellyMind spike', version: '0' });
  await client.connect();
  const libraries = await client.libraries();
  const docs = new Map<string, Doc>();
  for (const lib of libraries.filter((l) => l.type === 'movies' || l.type === 'tvshows')) {
    const { items } = await client.items({ libraryId: lib.id, types: ['Movie', 'Series'], limit: 1000, fields: ['Overview', 'Genres', 'People'] });
    for (const i of items) {
      if (!i.Id || !i.Overview) continue;
      docs.set(i.Id, {
        title: i.Name ?? '', year: i.ProductionYear ?? null, type: i.Type ?? '', genres: i.Genres ?? [], overview: i.Overview,
        people: (i.People ?? []).slice(0, 6).flatMap((p) => p.Name ?? []), groups: [],
      });
    }
  }
  for (const lib of libraries.filter((l) => l.type === 'boxsets')) {
    for (const c of await client.children(lib.id)) {
      for (const m of c.Id ? await client.children(c.Id) : []) docs.get(m.Id ?? '')?.groups.push(c.Id ?? '');
    }
  }
  if (client.log.some((r) => r.method !== 'GET')) throw new Error('Something other than a read was attempted');

  const all = [...docs.values()];
  // An even spread, the same on every run.
  const sample = all.map((_, i) => i).filter((i) => i % Math.max(1, Math.floor(all.length / 96)) === 0).slice(0, 96);
  const provider = new OpenAiCompatibleProvider({ ...ai, llm: { model: ai.llm?.model === 'fast' || !ai.llm ? 'fast' : ai.llm.model } });
  const Reply = z.object({ known: z.boolean(), description: z.string() });
  const system =
    'You are given the title of a movie or TV show. From your own knowledge, write what someone would type to find it when they cannot ' +
    'remember its name: one casual sentence of 8 to 20 words about the story, setting or mood. Never use the title, any word from the ' +
    'title, or the name of a character, actor or director. Set known to false if you do not know this title.';
  const queries: Trial['queries'] = [];
  // Out of order, so a run cut short still covers the whole library.
  const waiting = sample.toSorted((x, y) => ((x * 7919) % 997) - ((y * 7919) % 997));
  let refused = 0;
  let failed = 0;
  // The chat model answers slowly, so this stops on time and keeps what it has.
  const deadline = AbortSignal.timeout(270_000);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = waiting.shift(); i !== undefined && !deadline.aborted; i = waiting.shift()) {
      const d = all[i] as Doc;
      try {
        const r = await provider.chatJson({ system, user: `${d.title} (${d.year ?? 'year unknown'}, ${d.type})`, name: 'memory', schema: Reply, signal: deadline });
        const words = (s: string) => new Set(s.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
        const leak = [...words(d.title)].some((w) => words(r.description).has(w));
        if (r.known && !leak) queries.push({ doc: i, text: r.description });
        else refused++;
      } catch {
        failed++;
      }
    }
  }));
  writeFileSync(join(folder, 'trial.json'), JSON.stringify({ docs: all, queries } satisfies Trial), { mode: 0o600 });
  console.log(`${all.length} titles, ${queries.length} queries kept, ${refused} dropped, ${failed} failed, ${waiting.length} not reached, ${all.filter((d) => d.groups.length).length} titles in collections`);
}

const text = (d: Doc) => `${d.title}${d.year ? ` (${d.year})` : ''}. ${d.type === 'Series' ? 'TV series' : 'Movie'}. ${d.genres.join(', ')}. ${d.overview} With ${d.people.join(', ')}.`;
const words = (s: string) => (s.toLowerCase().normalize('NFD').match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2).map((w) => w.replace(/(ing|ed|es|s)$/, ''));

/** Plain full-text ranking, as a database would do it. */
function bm25(docs: string[]): (q: string) => number[] {
  const bags = docs.map((d) => {
    const m = new Map<string, number>();
    for (const w of words(d)) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  });
  const lengths = bags.map((m) => [...m.values()].reduce((x, y) => x + y, 0));
  const mean = lengths.reduce((x, y) => x + y, 0) / docs.length;
  const df = new Map<string, number>();
  for (const m of bags) for (const w of m.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  return (q) => bags.map((m, i) => words(q).reduce((s, w) => {
    const n = df.get(w) ?? 0;
    const tf = m.get(w) ?? 0;
    return tf ? s + Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * (lengths[i] ?? 0)) / mean))) : s;
  }, 0));
}

/** The fallback with no model: people, genres, decade and distinctive plot words, as a sparse vector. */
function features(docs: Doc[]): Map<string, number>[] {
  const df = new Map<string, number>();
  const bags = docs.map((d) => new Set(words(d.overview)));
  for (const m of bags) for (const w of m) df.set(w, (df.get(w) ?? 0) + 1);
  return docs.map((d, i) => {
    const group = (entries: [string, number][], weight: number): [string, number][] => {
      const length = Math.hypot(...entries.map(([, v]) => v)) || 1;
      return entries.map(([k, v]) => [k, (v / length) * Math.sqrt(weight)]);
    };
    return new Map([
      ...group([...(bags[i] ?? [])].filter((w) => (df.get(w) ?? 0) > 1).map((w) => [`w:${w}`, Math.log(docs.length / (df.get(w) ?? 1))]), 0.4),
      ...group(d.genres.map((g) => [`g:${g}`, 1]), 0.35),
      ...group(d.people.map((p) => [`p:${p}`, 1]), 0.2),
      ...group(d.year ? [[`d:${Math.floor(d.year / 10)}`, 1]] : [], 0.05),
    ]);
  });
}

const order = (scores: number[]) => scores.map((s, i) => [s, i] as const).toSorted((x, y) => y[0] - x[0]).map(([, i]) => i);
const fuse = (meaning: number[], byWord: number[], weight: number) => {
  const s = meaning.map(() => 0);
  meaning.forEach((doc, rank) => (s[doc] = (s[doc] ?? 0) + 1 / (60 + rank)));
  byWord.forEach((doc, rank) => (s[doc] = (s[doc] ?? 0) + weight / (60 + rank)));
  return order(s);
};
function findScore(name: string, trial: Trial, rank: (q: number) => number[]): void {
  const at = trial.queries.map((q, i) => rank(i).indexOf(q.doc) + 1);
  const share = (k: number) => `${Math.round((100 * at.filter((r) => r <= k).length) / at.length)}%`;
  console.log(`  find    ${name.padEnd(22)} first ${share(1)}  top 5 ${share(5)}  top 10 ${share(10)}  mrr ${(at.reduce((s, r) => s + 1 / r, 0) / at.length).toFixed(3)}`);
}
/** How often the nearest titles share a collection, which someone put together by hand or by rule. */
function similarScore(name: string, docs: Doc[], near: (i: number) => number[]): void {
  let hit = 0, possible = 0, genre = 0, rows = 0;
  docs.forEach((d, i) => {
    const list = near(i).filter((j) => j !== i).slice(0, 10);
    const mine = new Set(d.genres);
    if (mine.size) {
      rows++;
      genre += list.filter((j) => docs[j]?.genres.some((g) => mine.has(g))).length / 10;
    }
    if (!d.groups.length) return;
    const mates = docs.filter((o, j) => j !== i && o.groups.some((g) => d.groups.includes(g))).length;
    possible += Math.min(10, mates);
    hit += list.filter((j) => docs[j]?.groups.some((g) => d.groups.includes(g))).length;
  });
  console.log(`  similar ${name.padEnd(22)} same collection ${Math.round((100 * hit) / (possible || 1))}%  shares a genre ${Math.round((100 * genre) / rows)}%`);
}

async function model(name: string, folder: string): Promise<void> {
  const trial = JSON.parse(readFileSync(join(folder, 'trial.json'), 'utf8')) as Trial;
  const { docs, queries } = trial;
  const lexical = bm25(docs.map(text));
  const byWords = queries.map((q) => order(lexical(q.text)));
  if (name === 'none') {
    findScore('full text only', trial, (i) => byWords[i] ?? []);
    const f = features(docs);
    similarScore('no model', docs, (i) => order(f.map((v) => [...(f[i] ?? [])].reduce((s, [k, x]) => s + x * (v.get(k) ?? 0), 0))));
    return;
  }
  const spec = MODELS[name];
  if (!spec) throw new Error('Unknown model');
  const clock = performance.now();
  const e = await LocalEmbedder.open(join(folder, 'models', name), { ...spec, repository: '', licence: '', dimensions: 0, files: {} });
  const loaded = performance.now();
  const vectors = await e.embed(docs.map(text), 'document');
  const done = performance.now();
  const times: number[] = [];
  const asked: number[][] = [];
  for (const q of queries) {
    const t = performance.now();
    asked.push((await e.embed([q.text], 'query'))[0] ?? []);
    times.push(performance.now() - t);
  }
  const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * (y[i] ?? 0), 0);
  const near = (v: number[]) => order(vectors.map((d) => dot(v, d)));
  console.log(`${spec.name}: ${vectors[0]?.length} numbers, opens in ${Math.round(loaded - clock)} ms, ${((done - loaded) / docs.length).toFixed(1)} ms a title, query ${times.toSorted((x, y) => x - y)[times.length >> 1]?.toFixed(1)} ms, memory ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
  const byMeaning = asked.map(near);
  findScore('meaning only', trial, (i) => byMeaning[i] ?? []);
  for (const w of [1, 0.5, 0.25]) findScore(`with full text x${w}`, trial, (i) => fuse(byMeaning[i] ?? [], byWords[i] ?? [], w));
  similarScore('meaning', docs, (i) => near(vectors[i] ?? []));
  await e.close();
}

await (mode === 'prepare' ? prepare(a) : model(a, b));
