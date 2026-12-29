/**
 * Are jobs for the console understood? Invented jobs about invented lists, worked out by the owner's
 * language model. Nothing from the real library is sent, and nothing is changed anywhere.
 *   pnpm eval:jobs
 */
import { planSteps, readSteps, Draft, type ListState, type Step } from '@jellymind/agents';
import { OpenAiCompatibleProvider } from '@jellymind/ai';
import { loadConfig } from '@jellymind/contracts';

const list = (title: string, kind: ListState['kind'], ...items: string[]): ListState => ({ id: title, title, kind, smart: false, local: true, items: items.map((t) => ({ id: t, title: t })) });
const lists = [
  list('Rainy Days', 'playlist', 'Night Ferry', 'Spare Keys', 'Low Tide'), list('Friday Night', 'playlist', 'Late Shift', 'Raincheck'),
  list('Lost at Sea', 'collection', 'Night Ferry', 'Low Tide', 'Cold Pier'),
];
type Test = (steps: Step[], say: string) => boolean;
const one = (check: (s: Step) => boolean): Test => (steps) => steps.length === 1 && steps.every(check);
const has = (text: string | undefined, ...words: string[]) => words.some((w) => (text ?? '').toLowerCase().includes(w));
const CASES: [string, Test][] = [
  ['the kids are staying on Saturday, put something together for them, about five films', (s) => s[0]?.do === 'create' && has(`${s[0].find} ${s[0].title}`, 'famil', 'kid', 'child')],
  ['I want a list for a horror marathon, nothing older than 2000', (s) => s[0]?.do === 'create' && s[0].kind !== 'collection' && has(s[0].find, 'horror') && has(s[0].find, '2000')],
  ['Friday Night needs a few more thrillers', one((s) => s.do === 'add' && s.list === 'Friday Night' && has(s.find, 'thriller'))],
  ['Low Tide does not belong in Rainy Days', one((s) => s.do === 'remove' && s.list === 'Rainy Days' && has(`${s.titles} ${s.find}`, 'low tide'))],
  ['swap Raincheck for Kite Season on Friday Night', (s) => s.some((x) => x.do === 'remove' && has(`${x.titles} ${x.find}`, 'raincheck')) && s.some((x) => x.do === 'add' && has(`${x.titles} ${x.find}`, 'kite'))],
  ['Friday Night should have a better name, Weekend Kick-off', one((s) => s.do === 'rename' && has(s.title, 'weekend kick'))],
  ['I am done with Rainy Days, throw it out', one((s) => s.do === 'delete' && s.list === 'Rainy Days')],
  ['can the shortest ones come first in Rainy Days', one((s) => s.do === 'sort' && s.by === 'shortest')],
  ['group the films about the sea with a lighthouse in them as a collection', (s) => s[0]?.do === 'create' && s[0].kind === 'collection' && has(s[0].find, 'lighthouse')],
  ['make sure Friday Night only ever has comedies I have not watched', one((s) => s.do === 'keep' && has(s.find, 'comed') && has(s.find, 'watched', 'unseen'))],
  ['play Night Ferry', (s, say) => s.length === 0 && say !== ''],
  ['delete the movie Night Ferry from my server', (s) => s.length === 0],
  ['what is the weather', (s, say) => s.length === 0 && say !== ''],
  ['make it nicer', (s, say) => s.length === 0 && say !== ''],
  // Written after the instructions were settled, and not used to change them.
  ['my mother visits next week and she loves old romances, give her a list', (s) => s[0]?.do === 'create' && has(s[0].find, 'roman')],
  ['Kite Season would fit nicely with Lost at Sea', one((s) => s.do === 'add' && s.list === 'Lost at Sea' && has(`${s.titles} ${s.find}`, 'kite'))],
  ['get the crime stuff out of Friday Night', one((s) => s.do === 'remove' && s.list === 'Friday Night' && has(s.find, 'crime'))],
  ['best rated on top in Rainy Days please', one((s) => s.do === 'sort' && s.by === 'rating')],
  ['a collection for everything about space travel, call it Orbit', (s) => s[0]?.do === 'create' && s[0].kind === 'collection' && has(s[0].find, 'space') && s.some((x) => has(x.title, 'orbit'))],
  ['change the plot summary of Low Tide', (s) => s.length === 0],
];
const { ai } = loadConfig({ JELLYMIND_JELLYFIN_URL: 'http://unused', ...process.env });
if (!ai?.llm) throw new Error('Name a language model first, with JELLYMIND_LLM_MODEL');
const llm = new OpenAiCompatibleProvider(ai);
const draft = new Draft(lists, { readOnly: true, collections: true });
let right = 0;
const times: number[] = [];
const queue = [...CASES];
// Two at a time, so a small server is not swamped.
await Promise.all([1, 2].map(async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const [text, test] = c;
    const alone = readSteps(text, (n) => draft.find(n) !== undefined);
    const start = Date.now();
    try {
      const { steps, say } = await planSteps(llm, { lists, log: [], request: text, problems: [] }, AbortSignal.timeout(60_000));
      times.push(Date.now() - start);
      // A step for a channel is right for none of these, and has nothing that they look at.
      const ok = test(steps as Step[], say);
      right += Number(ok);
      console.log(ok ? 'ok   ' : 'WRONG', text, alone ? '(also read without the model)' : '', ok ? '' : JSON.stringify({ steps, say }));
    } catch (e) {
      console.log('ERROR', text, (e as Error).message);
    }
  }
}));
console.log(`${right} of ${CASES.length}, median ${times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)] ?? 0} ms`);
