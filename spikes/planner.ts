/**
 * Does the AI server's chat model follow the QueryPlan schema? The prompts are invented; nothing
 * from the library is sent. Run with `scripts/with-env.sh node spikes/planner.ts [model]`.
 */
import { AiError, OpenAiCompatibleProvider } from '@jellymind/ai';
import { loadConfig, QueryPlanSchema, type QueryPlan } from '@jellymind/contracts';

const { ai } = loadConfig(process.env);
if (!ai) throw new Error('Set JELLYMIND_AI_BASE_URL');
const model = process.argv[2] ?? ai.llm?.model ?? 'fast';
const provider = new OpenAiCompatibleProvider({ ...ai, llm: { model } });

const system = `Turn a request to a home movie and TV app into a query plan.
Known genres: Action, Comedy, Crime, Drama, Horror, Romance, Science Fiction, Thriller.
Use only known genres. Use null or an empty list for anything the request does not mention.
Intents: play = start a named title now; resume = carry on something half watched;
continue_series = the next episode of a named series; similar_to = titles like a named one;
control = a command to the player, such as pause, skip or subtitles; refine = narrow the previous
results; question = asks for a fact; search = everything else.
referenceTitle is the title the request names, for play, resume, continue_series and similar_to.
semanticQuery holds mood, theme or plot. lexicalQuery holds exact names or titles.
Today is ${new Date().toISOString().slice(0, 10)}.`;

const cases: [string, (p: QueryPlan) => boolean][] = [
  ['that heist movie with the twist ending', (p) => p.intent === 'search' && !!p.semanticQuery],
  ['unwatched comedies from the 90s', (p) => p.filters.unwatchedOnly && p.filters.yearFrom === 1990 && p.filters.yearTo === 1999 && p.filters.genres.includes('Comedy')],
  ['something funny under 95 minutes', (p) => p.filters.maxRuntimeMinutes !== null && p.filters.maxRuntimeMinutes <= 95],
  ['play The Long Orbit', (p) => p.intent === 'play' && p.referenceTitle === 'The Long Orbit'],
  ['next episode of Hollow Pines', (p) => p.intent === 'continue_series' && p.referenceTitle === 'Hollow Pines'],
  ['more like Night Ferry', (p) => p.intent === 'similar_to' && p.referenceTitle === 'Night Ferry'],
  ['highest rated sci-fi series', (p) => p.sort === 'rating' && p.filters.types.includes('Series') && p.filters.genres.includes('Science Fiction')],
  ['skip the intro', (p) => p.intent === 'control'],
];

let valid = 0;
let right = 0;
const times: number[] = [];
for (const [user, expected] of cases) {
  const started = performance.now();
  try {
    const plan = await provider.chatJson({ system, user, name: 'query_plan', schema: QueryPlanSchema });
    valid++;
    const ok = expected(plan);
    if (ok) right++;
    console.log(ok ? 'right ' : 'WRONG ', user, ok ? '' : JSON.stringify(plan));
  } catch (e) {
    console.log('FAILED', user, '-', e instanceof AiError ? e.message : 'unexpected error');
  }
  times.push(performance.now() - started);
}
times.sort((a, b) => a - b);
console.log(`\nmodel ${model}: ${valid}/${cases.length} valid, ${right}/${cases.length} as expected`);
console.log(`time: median ${Math.round(times[times.length >> 1] ?? 0)} ms, slowest ${Math.round(times.at(-1) ?? 0)} ms`);
