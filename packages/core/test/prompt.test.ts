import { FakeAiProvider } from '@jellymind/ai';
import { EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import { describe, expect, it } from 'vitest';
import { planPrompt, readPrompt, refine, TitleIndex, type Vocabulary } from '../src/index.ts';
import { item, LIBRARY } from './library.ts';

const v: Vocabulary = {
  genres: ['Sci-fi', 'Comedy', 'Drama', 'Horror', 'Mystery', 'Thriller', 'War'], lists: ['Friday Night', 'Lost at Sea'],
  people: new Map([['mara voss', 'Mara Voss'], ['ivo lind', 'Ivo Lind']]), titles: new TitleIndex([...LIBRARY, item('best', 'Best in Show')]),
};
const NOW = new Date('2026-12-26');
const read = (s: string) => readPrompt(s, v, NOW);
type Want = Partial<Omit<QueryPlan, 'filters'>> & { filters?: Partial<QueryPlan['filters']> };
const plan = (w: Want): QueryPlan => ({ ...EMPTY_PLAN, ...w, filters: { ...EMPTY_PLAN.filters, ...w.filters } });

describe('reading a prompt without a language model', () => {
  it.each<[string, Want]>([
    ['unwatched comedies from the 90s', { filters: { genres: ['Comedy'], unwatchedOnly: true, yearFrom: 1990, yearTo: 1999 } }],
    ['sci-fi movies under two hours', { filters: { genres: ['Sci-fi'], types: ['Movie'], maxRuntimeMinutes: 120 } }],
    ['something under 90 minutes', { filters: { maxRuntimeMinutes: 90 } }],
    ['movies under an hour and a half', { filters: { types: ['Movie'], maxRuntimeMinutes: 90 } }],
    ['highest rated mystery series', { sort: 'rating', filters: { genres: ['Mystery'], types: ['Series'] } }],
    ['movies with Mara Voss', { filters: { people: ['Mara Voss'], types: ['Movie'] } }],
    ["horror movies I haven't seen", { filters: { genres: ['Horror'], types: ['Movie'], unwatchedOnly: true } }],
    ['thrillers from my list', { filters: { genres: ['Thriller'], savedOnly: true } }],
    ['comedies in the lost at sea collection', { filters: { genres: ['Comedy'], list: 'Lost at Sea' } }],
    ['early 2000s dramas', { filters: { genres: ['Drama'], yearFrom: 2000, yearTo: 2004 } }],
    ['movies before 1980', { filters: { types: ['Movie'], yearTo: 1979 } }],
    ['the newest shows', { sort: 'newest', filters: { types: ['Series'] } }],
    ['funny movies from the eighties', { filters: { genres: ['Comedy'], types: ['Movie'], yearFrom: 1980, yearTo: 1989 } }],
  ])('%s', (text, want) => expect(read(text)).toEqual({ plan: plan(want), sure: true }));

  it('keeps what it cannot place as a description', () => {
    expect(read('a heist that goes wrong')).toEqual({ plan: plan({ semanticQuery: 'a heist that goes wrong' }), sure: false });
    expect(read('sci-fi about loneliness from the 80s')).toMatchObject({ sure: false, plan: { semanticQuery: 'loneliness', filters: { genres: ['Sci-fi'], yearFrom: 1980 } } });
  });
  it('does not take a title apart', () => expect(read('best in show')).toEqual({ plan: plan({ lexicalQuery: 'best in show' }), sure: true }));
  it.each<[string, Want]>([
    ['play the long orbit', { intent: 'play', referenceTitle: 'the long orbit' }],
    ['Resume night fery', { intent: 'resume', referenceTitle: 'night fery' }],
    ['next episode of Hollow Pines', { intent: 'continue_series', referenceTitle: 'Hollow Pines' }],
    ['continue hollow pines', { intent: 'continue_series', referenceTitle: 'hollow pines' }],
    ['something like Low Tide', { intent: 'similar_to', referenceTitle: 'Low Tide' }],
    ['play my friday night playlist', { intent: 'play', filters: { list: 'Friday Night' } }],
    ['skip the intro', { intent: 'control' }],
  ])('command: %s', (text, want) => expect(read(text)).toEqual({ plan: plan(want), sure: true }));
  it('does not take a description for a command', () => {
    expect(read('play fighting puppies').plan.intent).toBe('search');
    expect(read('people who like cooking').plan.intent).toBe('search');
  });
  it('adds a follow-up to what came before', () => {
    const before = read('sci-fi about loneliness from the 80s').plan;
    const after = refine(before, read('only unwatched ones under two hours').plan);
    expect(after).toMatchObject({ semanticQuery: 'loneliness', filters: { genres: ['Sci-fi'], yearFrom: 1980, yearTo: 1989, unwatchedOnly: true, maxRuntimeMinutes: 120 } });
    expect(refine(before, read('from the 90s').plan).filters).toMatchObject({ yearFrom: 1990, yearTo: 1999 });
  });
});

describe('asking the language model', () => {
  class Scripted extends FakeAiProvider {
    replies: unknown[];
    asked = 0;
    constructor(...replies: unknown[]) {
      super();
      this.replies = replies;
    }
    override chatJson: FakeAiProvider['chatJson'] = async ({ schema }) => {
      this.asked++;
      return schema.parse(this.replies.shift());
    };
  }
  it('keeps only genres, lists and people that exist', async () => {
    const llm = new Scripted(plan({ semanticQuery: 'sad', filters: { genres: ['Science Fiction', 'Space Opera'], people: ['Mara Voss', 'Nobody Here'], list: 'Made up', maxRuntimeMinutes: 0 } }));
    expect(await planPrompt('x', llm, v)).toEqual(plan({ semanticQuery: 'sad, Nobody Here', filters: { genres: ['Sci-fi'], people: ['Mara Voss'] } }));
  });
  it('tries once more, then gives up', async () => {
    const once = new Scripted({}, plan({}));
    expect(await planPrompt('x', once, v)).toEqual(plan({}));
    const never = new Scripted({}, {}, {});
    expect(await planPrompt('x', never, v)).toBeUndefined();
    expect(never.asked).toBe(2);
  });
});
