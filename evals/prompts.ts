/**
 * Are prompts understood? Invented prompts about an invented library, first without a language
 * model, then with the owner's when one is named. Nothing from the real library is sent.
 *   pnpm eval:prompts
 */
import { OpenAiCompatibleProvider } from '@jellymind/ai';
import { loadConfig, type QueryPlan } from '@jellymind/contracts';
import { planPrompt, readPrompt, TitleIndex, type IndexItem, type Vocabulary } from '@jellymind/core';

const title = (name: string, type: 'Movie' | 'Series' = 'Movie'): IndexItem => ({ id: name, type, title: name, genres: [], tags: [], people: [], studios: [], overview: '', collections: [] });
const people = ['Mara Voss', 'Teo Lindqvist', 'Ivo Harrow'];
const v: Vocabulary = {
  genres: ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Drama', 'Family', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-fi', 'Thriller', 'War'],
  lists: ['Friday Night', 'Lost at Sea'], people: new Map(people.map((p) => [p.toLowerCase(), p])),
  titles: new TitleIndex([...['The Long Orbit', 'Night Ferry', 'Low Tide', 'Spare Keys', 'Second Sun'].map((t) => title(t)), title('Hollow Pines', 'Series'), title('Signal North', 'Series')]),
};
type Test = (p: QueryPlan) => boolean;
const f = (p: QueryPlan) => p.filters;
const about = (...words: string[]): Test => (p) => p.intent === 'search' && words.some((w) => `${p.semanticQuery} ${p.lexicalQuery}`.toLowerCase().includes(w));
const and = (...all: Test[]): Test => (p) => all.every((t) => t(p));
const genre = (...g: string[]): Test => (p) => f(p).genres.toSorted().join() === g.toSorted().join();
const years = (from: number | null, to: number | null): Test => (p) => f(p).yearFrom === from && f(p).yearTo === to;
const named = (intent: QueryPlan['intent'], t: string): Test => (p) => p.intent === intent && (p.referenceTitle ?? '').toLowerCase().includes(t);
const type = (t: 'Movie' | 'Series'): Test => (p) => f(p).types.join() === t;
const under = (m: number): Test => (p) => f(p).maxRuntimeMinutes === m;
const not = (...g: string[]): Test => (p) => f(p).notGenres.toSorted().join() === g.toSorted().join() && !f(p).genres.some((x) => g.includes(x));
/** Each word is one to avoid, and none is looked for. */
const avoids = (...words: string[]): Test => (p) => words.every((w) => p.avoid.some((a) => a.includes(w)) && !`${p.semanticQuery}`.toLowerCase().includes(w));
const nothingLeftOut: Test = (p) => !p.avoid.length && !f(p).notGenres.length && !f(p).notPeople.length;
/** Left out, and not looked for as well. */
const notWith = (...names: string[]): Test => (p) => f(p).notPeople.toSorted().join() === names.toSorted().join() && !f(p).people.some((x) => names.includes(x)) && !names.some((n) => `${p.semanticQuery} ${p.lexicalQuery}`.includes(n));
const unwatched: Test = (p) => f(p).unwatchedOnly;

/** The last part says which must be right without a language model too. */
const CASES: [string, Test, 'both' | 'model'][] = [
  ['unwatched comedies from the 90s', and(unwatched, genre('Comedy'), years(1990, 1999)), 'both'],
  ['sci-fi movies under two hours', and(genre('Sci-fi'), type('Movie'), under(120)), 'both'],
  ['horror movies I have not seen', and(genre('Horror'), unwatched), 'both'],
  ['highest rated thrillers', and(genre('Thriller'), (p) => p.sort === 'rating'), 'both'],
  ['newest shows', and(type('Series'), (p) => p.sort === 'newest'), 'both'],
  ['anything with Mara Voss', (p) => f(p).people.join() === 'Mara Voss', 'both'],
  ['mysteries starring teo lindqvist from the 2010s', and(genre('Mystery'), years(2010, 2019), (p) => f(p).people.join() === 'Teo Lindqvist'), 'both'],
  ['something under 95 minutes', under(95), 'both'],
  ['movies from 1994', and(type('Movie'), years(1994, 1994)), 'both'],
  ['war films before 1970', and(genre('War'), years(null, 1969)), 'both'],
  ['romances from my list', and(genre('Romance'), (p) => f(p).savedOnly), 'both'],
  ['play the long orbit', named('play', 'long orbit'), 'both'],
  ['watch night ferry', named('play', 'night ferry'), 'both'],
  ['resume low tide', named('resume', 'low tide'), 'both'],
  ['next episode of hollow pines', named('continue_series', 'hollow pines'), 'both'],
  ['continue signal north', named('continue_series', 'signal north'), 'both'],
  ['more like second sun', named('similar_to', 'second sun'), 'both'],
  ['something similar to spare keys', named('similar_to', 'spare keys'), 'both'],
  ['skip the intro', (p) => p.intent === 'control', 'both'],
  ['turn on subtitles', (p) => p.intent === 'control', 'both'],
  ['that heist movie with the twist ending', about('heist'), 'both'],
  ['a lonely robot looks after the last plant', about('robot'), 'both'],
  ['slow and quiet sci-fi', and(genre('Sci-fi'), about('slow', 'quiet')), 'both'],
  ['two sisters who run a hotel', about('sister', 'hotel'), 'both'],
  ['animated movies about loneliness', and(genre('Animation'), about('lone')), 'both'],
  ['comedies in the lost at sea collection', and(genre('Comedy'), (p) => f(p).list === 'Lost at Sea'), 'both'],
  ['play my friday night playlist', (p) => p.intent === 'play' && (f(p).list === 'Friday Night' || /friday/i.test(p.referenceTitle ?? '')), 'both'],
  ['something to cheer me up after a bad day', about('cheer', 'uplift', 'happy', 'feel', 'light', 'comfort', 'funny'), 'both'],
  ['a short one before bed, nothing scary', and((p) => (f(p).maxRuntimeMinutes ?? 0) > 0, not('Horror'), avoids('scar')), 'both'],
  ['a detective show, but not too dark', and(type('Series'), about('detective'), not(), avoids('dark')), 'both'],
  ['comedies, no animation', and(genre('Comedy'), not('Animation')), 'both'],
  ['sci-fi without romance from the 80s', and(genre('Sci-fi'), not('Romance'), years(1980, 1989)), 'both'],
  ['anything but war movies', not('War'), 'both'],
  ['no horror or thrillers', not('Horror', 'Thriller'), 'both'],
  ['dramas, nothing sad', and(genre('Drama'), avoids('sad')), 'both'],
  ['something like low tide, but not too dark', and(named('similar_to', 'low tide'), avoids('dark')), 'both'],
  ['a heist movie, no clowns', and(about('heist'), avoids('clown')), 'both'],
  ['thrillers, nothing with Mara Voss', and(genre('Thriller'), notWith('Mara Voss')), 'both'],
  ['no teo lindqvist movies', notWith('Teo Lindqvist'), 'both'],
  ['a heist without Ivo Harrow or Mara Voss', and(about('heist'), notWith('Ivo Harrow', 'Mara Voss')), 'both'],
  ['dramas with Mara Voss, no animation', and(genre('Drama'), not('Animation'), notWith(), (p) => f(p).people.join() === 'Mara Voss'), 'both'],
  ['a comedy, not too long', and(genre('Comedy'), (p) => (f(p).maxRuntimeMinutes ?? 0) > 0, nothingLeftOut), 'both'],
  ['a man with no name rides into town', and(about('name', 'rides', 'stranger', 'nameless'), nothingLeftOut), 'both'],
  ['something cheerful for a rainy day', and(about('cheer', 'rain'), nothingLeftOut), 'both'],
  ['I had enough of blood and guts, give me a gentle mystery', and(genre('Mystery'), (p) => p.avoid.some((a) => /blood|gor|guts|viol/.test(a))), 'model'],
  ['a mystery please, I cannot stand Ivo Harrow', and(genre('Mystery'), notWith('Ivo Harrow')), 'model'],
  ['put that ferry movie on', named('play', 'ferry'), 'model'],
  ['we are in the mood for the kind of film second sun is', named('similar_to', 'second sun'), 'model'],
  ['old black and white crime pictures', and(genre('Crime'), about('black')), 'model'],
  ['what can the kids watch in under an hour and a half', and(under(90), (p) => f(p).genres.includes('Family') || /kid|famil|child/i.test(p.semanticQuery ?? '')), 'model'],
  ['pick up hollow pines where I left off', (p) => (p.intent === 'resume' || p.intent === 'continue_series') && /hollow/i.test(p.referenceTitle ?? ''), 'model'],
  ['films from the decade before last with ivo harrow', and(years(2000, 2009), (p) => f(p).people.join() === 'Ivo Harrow'), 'model'],
];
const NOW = new Date();
let failed = false;
const score = (name: string, results: [string, boolean][], gate: number) => {
  const right = results.filter(([, ok]) => ok).length;
  if (right / results.length < gate) failed = true;
  console.log(`${right / results.length < gate ? 'BELOW' : 'ok   '} ${name}: ${right} of ${results.length} (gate ${gate * 100}%)`);
  for (const [text, ok] of results) if (!ok) console.log(`        wrong: ${text}`);
};
const both = CASES.filter(([, , who]) => who === 'both');
const clock = performance.now();
score('without a language model', both.map(([text, test]) => [text, test(readPrompt(text, v, NOW).plan)]), 0.95);
console.log(`        ${((performance.now() - clock) / both.length).toFixed(2)} ms each`);

const { ai } = loadConfig({ JELLYMIND_JELLYFIN_URL: 'http://unused', ...process.env });
if (ai?.llm) {
  const llm = new OpenAiCompatibleProvider(ai);
  const results: [string, boolean][] = [];
  const times: number[] = [];
  const waiting = [...CASES];
  let none = 0;
  // Three at a time: the server slows down sharply beyond that.
  await Promise.all([1, 2, 3].map(async () => {
    for (let c = waiting.shift(); c; c = waiting.shift()) {
      const [text, test] = c;
      const read = readPrompt(text, v, NOW);
      // As the app does it: the model is only asked when something is left to work out.
      if (read.sure) {
        results.push([text, test(read.plan)]);
        continue;
      }
      const from = performance.now();
      const plan = await planPrompt(text, llm, v, { now: NOW });
      times.push(performance.now() - from);
      if (!plan) none++;
      results.push([text, test(plan ?? read.plan)]);
    }
  }));
  score(`with ${ai.llm.model}`, results, 0.9);
  times.sort((a, b) => a - b);
  console.log(`        asked ${times.length} times, ${none} without an answer, median ${Math.round((times[times.length >> 1] ?? 0) / 100) / 10} s, slowest ${Math.round((times.at(-1) ?? 0) / 100) / 10} s`);
} else console.log('No JELLYMIND_LLM_MODEL is set, so only the first part ran');
process.exitCode = failed ? 1 : 0;
