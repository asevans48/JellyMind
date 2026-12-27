/**
 * Scores spoken prompts: macOS voices say them, the speech model writes them down, and Core has to find
 * the right title or person. Prints scores, never titles, unless --show is given.
 *   node evals/voice.ts [model] [--others] [--noise] [--show]
 * Made-up voices are clearer than people in a living room, so real scores will be lower. --noise adds hiss.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromPcm, SPEECH_BUILT_IN, SPEECH_MODELS } from '@jellymind/ai';
import { LocalRecogniser } from '@jellymind/ai/speech-local';
import { correct, readPrompt, TitleIndex, type IndexItem } from '@jellymind/core';

const root = join(import.meta.dirname, '..');
const flags = process.argv.slice(2);
const name = (flags.find((f) => !f.startsWith('--')) ?? SPEECH_BUILT_IN.name) as keyof typeof SPEECH_MODELS;
const [noise, show] = [flags.includes('--noise'), flags.includes('--show')];
/** Other titles than the ones the corrections were tuned on. */
const offset = flags.includes('--others') ? 1 : 0;
const data = join(root, '.eval/trial.json');
if (!existsSync(data)) throw new Error('Run pnpm eval:prepare first');
const { docs } = JSON.parse(readFileSync(data, 'utf8')) as { docs: { title: string; type: string; year: number | null; genres: string[]; people: string[]; overview: string }[] };
const items = docs.map((d, i): IndexItem => ({
  id: String(i), type: d.type === 'Series' ? 'Series' : 'Movie', title: d.title, year: d.year ?? undefined, genres: d.genres, tags: [], people: d.people, studios: [], overview: d.overview, collections: [],
}));
const vocabulary = {
  titles: new TitleIndex(items), people: new Map(items.flatMap((i) => i.people).map((p) => [p.toLowerCase(), p])),
  genres: [...new Set(items.flatMap((i) => i.genres))], lists: [],
};
const spread = <T>(all: T[], n: number) => all.filter((_, i) => i % Math.max(1, Math.floor(all.length / n)) === offset).slice(0, n);
const same = (a = '', b = '') => a.toLowerCase() === b.toLowerCase();
const found = (title: string | null) => (title ? vocabulary.titles.find(title, { limit: 1, atLeast: 0.5 })[0]?.item.title : undefined);
const counts = new Map<string, number>();
for (const i of items) for (const p of i.people) counts.set(p, (counts.get(p) ?? 0) + 1);

type Case = { say: string; right(text: string): boolean };
const read = (text: string) => readPrompt(text, vocabulary).plan;
const sets: Record<string, Case[]> = {
  'play a title': spread(items, 60).map((i) => ({ say: `Play ${i.title}`, right: (t) => read(t).intent === 'play' && same(found(read(t).referenceTitle), i.title) })),
  'something like a title': spread(items.slice(3), 30).map((i) => ({ say: `Something like ${i.title}`, right: (t) => read(t).intent === 'similar_to' && same(found(read(t).referenceTitle), i.title) })),
  'movies with a person': spread([...counts].filter(([p, n]) => n > 1 && p.includes(' ')).map(([p]) => p), 30).map((p) => ({ say: `Movies with ${p}`, right: (t) => read(t).filters.people.some((x) => same(x, p)) })),
  'with conditions': [
    { say: 'Unwatched comedies from the nineties', right: (t) => read(t).filters.yearFrom === 1990 && read(t).filters.unwatchedOnly },
    { say: 'Something funny under two hours', right: (t) => read(t).filters.maxRuntimeMinutes === 120 },
    { say: 'Movies under ninety minutes', right: (t) => read(t).filters.maxRuntimeMinutes === 90 },
    { say: 'The best science fiction from my list', right: (t) => read(t).filters.savedOnly && read(t).sort === 'rating' },
    { say: 'Skip the intro', right: (t) => read(t).intent === 'control' }, { say: 'Go back thirty seconds', right: (t) => read(t).intent === 'control' },
    { say: 'Turn on the subtitles', right: (t) => read(t).intent === 'control' }, { say: 'Next episode', right: (t) => read(t).intent === 'control' },
  ],
};
const VOICES = ['Daniel', 'Karen', 'Moira', 'Samantha', 'Aman'];
const folder = mkdtempSync(join(tmpdir(), 'jellymind-voice-'));
const speech = await LocalRecogniser.open(join(root, 'models', name), SPEECH_MODELS[name]);
const times: number[] = [];
let n = 0;
console.log(`${name}${noise ? ', with hiss' : ''}`);
try {
  for (const [set, cases] of Object.entries(sets)) {
    let [plainRight, right] = [0, 0];
    for (const c of cases) {
      const file = join(folder, 'said.wav');
      execFileSync('say', ['-v', VOICES[n++ % VOICES.length] as string, '-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', c.say]);
      const wav = readFileSync(file);
      const audio = fromPcm(wav.subarray(wav.indexOf('data') + 8));
      // Repeatable, so two runs hear the same thing.
      let seed = n;
      if (noise) for (let i = 0; i < audio.length; i++) audio[i] = (audio[i] ?? 0) + 0.02 * (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1);
      const from = performance.now();
      const heard = await speech.transcribe(audio);
      times.push(performance.now() - from);
      const better = correct(heard, vocabulary);
      if (c.right(heard)) plainRight++;
      if (c.right(better)) right++;
      else if (show) console.log(`    said "${c.say}", heard "${heard}", took it as "${better}"`);
    }
    console.log(`  ${set.padEnd(24)} ${right} of ${cases.length} (${plainRight} before correcting)`);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
  await speech.close();
}
// The descriptions name nothing, so nothing in them may be replaced.
const { queries } = JSON.parse(readFileSync(data, 'utf8')) as { queries: { text: string }[] };
const free = [...queries.map((q) => q.text), 'Something funny for tonight', 'Play something funny', 'A detective show', 'Movies with a twist at the end', 'Something with a happy ending',
  'Shows with short episodes', 'Something like that one with the dog', 'A movie with a strong female lead', 'Shows with great characters', 'Something like that movie with the bus', 'Old westerns', 'Christmas movies for the family'];
const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const touched = free.filter((t) => bare(correct(t, vocabulary)) !== bare(t));
console.log(`  descriptions left alone  ${free.length - touched.length} of ${free.length}`);
if (show) for (const t of touched) console.log(`    "${t}" became "${correct(t, vocabulary)}"`);
const slow = times.toSorted((a, b) => a - b);
console.log(`  time: median ${slow[slow.length >> 1]?.toFixed(0)} ms, slowest ${slow.at(-1)?.toFixed(0)} ms`);
