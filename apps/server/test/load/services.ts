/** One of the servers JellyMind needs, in a process of its own so that it does not slow the others down. Started by load.ts. */
import { largeLibrary, manyUsers, MockJellyfin } from '@jellymind/jellyfin-mock';
import { EMPTY_PLAN } from '@jellymind/contracts';
import { StandIn } from '../../../../packages/ai/test/stand-in.ts';

export type Service = { kind: 'jellyfin'; titles: number; seed: number; users: number } | { kind: 'ai'; takes: number; tokens: number; perSecond: number[] };

interface Asked { messages: { content: string }[]; response_format?: { json_schema: { name: string; schema: unknown } } }
let named = 0;
/** Well-formed answers that depend on the question alone. */
function reply(body: string): unknown {
  const { messages, response_format: format } = JSON.parse(body) as Asked;
  const text = messages.at(-1)?.content ?? '';
  if (format?.json_schema.name === 'query_plan') return { ...EMPTY_PLAN, semanticQuery: text.slice(0, 200) };
  if (format?.json_schema.name === 'theme') return { name: `Invented row ${++named}`, description: 'Stories that were made up together.' };
  const known = /Consider each of these: (.*)\.$/.exec(text)?.[1]?.split(', ') ?? [];
  return { fits: known.length && text.length % 3 === 0 ? [{ genre: known[text.length % known.length], score: 8 }] : [] };
}

const what = JSON.parse(process.argv[2] ?? '') as Service;
if (what.kind === 'jellyfin') {
  const library = largeLibrary(what);
  const mock = await new MockJellyfin({ library, users: manyUsers(what.users, library.titles) }).start();
  // Asked at the end: whether anything but signing in was sent that could change it, and how often titles were read.
  process.on('message', () => process.send?.({ writes: mock.writes.filter((w) => w.route !== 'POST /Users/AuthenticateByName').length, requests: mock.requests.length }));
  process.send?.({ url: mock.url });
} else {
  const ai = await new StandIn({ takes: what.takes, pace: { tokens: what.tokens, perSecond: what.perSecond }, reply }).start();
  process.on('message', () => process.send?.({ asked: ai.asked.length, most: ai.most }));
  process.send?.({ url: ai.url });
}
process.on('disconnect', () => process.exit(0));
