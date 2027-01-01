import { FakeAiProvider } from '@jellymind/ai';
import { EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { planPrompt, readPrompt, refine, TitleIndex, type Vocabulary } from '../src/index.ts';
import { item, LIBRARY } from './library.ts';

const v: Vocabulary = {
  genres: ['Sci-fi', 'Comedy', 'Drama', 'Horror', 'Mystery', 'Thriller', 'War', 'Animation', 'Romance', 'Western'], lists: ['Friday Night', 'Lost at Sea'],
  people: new Map([['mara voss', 'Mara Voss'], ['ivo lind', 'Ivo Lind']]), titles: new TitleIndex([...LIBRARY, item('best', 'Best in Show'), item('way', 'No Way Back')]),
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
  it.each<[string, Want]>([
    ['no horror', { filters: { notGenres: ['Horror'] } }],
    ['comedies, no animation', { filters: { genres: ['Comedy'], notGenres: ['Animation'] } }],
    ['comedies but no animation', { filters: { genres: ['Comedy'], notGenres: ['Animation'] } }],
    ['comedies that are not animated', { filters: { genres: ['Comedy'], notGenres: ['Animation'] } }],
    ['anything but westerns', { filters: { notGenres: ['Western'] } }],
    ['no horror, westerns or war movies', { filters: { notGenres: ['Horror', 'Western', 'War'] } }],
    ['no horror, comedies', { filters: { genres: ['Comedy'], notGenres: ['Horror'] } }],
    ['movies without romance from the 90s', { filters: { types: ['Movie'], notGenres: ['Romance'], yearFrom: 1990, yearTo: 1999 } }],
    ['comedies, no shows', { filters: { genres: ['Comedy'], types: ['Movie'] } }],
    // Somebody who wants nothing scary wants no horror either. "Not too scary" leaves that open.
    ['nothing scary', { avoid: ['scary'], filters: { notGenres: ['Horror'] } }],
    ['no westerns and not too scary', { avoid: ['scary'], filters: { notGenres: ['Western'] } }],
    ['horror but not too scary', { avoid: ['scary'], filters: { genres: ['Horror'] } }],
    ["I don't want anything sad", { avoid: ['sad'] }],
    ['dramas, nothing too sad or violent', { avoid: ['sad', 'violent'], filters: { genres: ['Drama'] } }],
    ['something like Low Tide but not too dark', { intent: 'similar_to', referenceTitle: 'low tide', avoid: ['dark'] }],
    ['no Mara Voss movies', { filters: { notPeople: ['Mara Voss'] } }],
    ['comedies, nothing with Mara Voss', { filters: { genres: ['Comedy'], notPeople: ['Mara Voss'] } }],
    ['no westerns or Mara Voss, please', { filters: { notGenres: ['Western'], notPeople: ['Mara Voss'] } }],
    ['no westerns and with Mara Voss', { filters: { notGenres: ['Western'], people: ['Mara Voss'] } }],
    ['nothing but Mara Voss movies', { filters: { types: ['Movie'], people: ['Mara Voss'] } }],
    ['something like Low Tide without Mara Voss', { intent: 'similar_to', referenceTitle: 'low tide', filters: { notPeople: ['Mara Voss'] } }],
    // These are filters, and nothing to avoid.
    ['a comedy, not too long', { filters: { genres: ['Comedy'], maxRuntimeMinutes: 120 } }],
    ['comedies, not watched', { filters: { genres: ['Comedy'], unwatchedOnly: true } }],
  ])('leaves out: %s', (text, want) => expect(read(text)).toEqual({ plan: plan(want), sure: true }));
  it.each<[string, Want]>([
    ['a short one before bed, nothing scary', { semanticQuery: 'before bed', avoid: ['scary'], filters: { notGenres: ['Horror'], maxRuntimeMinutes: 95 } }],
    ['a short one before bed nothing scary', { semanticQuery: 'before bed', avoid: ['scary'], filters: { notGenres: ['Horror'], maxRuntimeMinutes: 95 } }],
    ['a detective show, but not too dark', { semanticQuery: 'detective', avoid: ['dark'], filters: { types: ['Series'] } }],
    ['a heist without Mara Voss', { semanticQuery: 'heist', filters: { notPeople: ['Mara Voss'] } }],
    ['a heist, no clowns', { semanticQuery: 'heist', avoid: ['clowns'] }],
    ['not dark and funny', { semanticQuery: 'funny', avoid: ['dark'] }],
  ])('leaves out, and has the rest worked out: %s', (text, want) => expect(read(text)).toEqual({ plan: plan(want), sure: false }));
  it.each(['a man with no name', 'a man who is not violent', 'a world where nothing sad happens', 'two sisters, not friends, who run a hotel', 'movies with no one in them'])(
    'does not take a plot for something to leave out: %s', (text) => expect(read(text).plan).toMatchObject({ avoid: [], filters: { notGenres: [], notPeople: [] } }));
  it('knows a title with a "no" in it', () => {
    expect(read('no way back')).toEqual({ plan: plan({ lexicalQuery: 'no way back' }), sure: true });
    expect(read('play no way back').plan).toMatchObject({ intent: 'play', avoid: [] });
  });
  it('is quick, however often somebody says no', () => {
    const started = performance.now();
    for (const text of ['not '.repeat(120), 'no horror, '.repeat(45), 'x no, '.repeat(80)]) read(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it('lets the last word count in a follow-up', () => {
    const horror = refine(read('horror from the 80s').plan, read('no horror').plan);
    expect(horror.filters).toMatchObject({ genres: [], notGenres: ['Horror'], yearFrom: 1980 });
    expect(refine(horror, read('horror').plan).filters).toMatchObject({ genres: ['Horror'], notGenres: [] });
    expect(refine(read('dramas, nothing sad').plan, read('not too dark').plan)).toMatchObject({ avoid: ['sad', 'dark'], filters: { genres: ['Drama'] } });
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
  it('puts what is not wanted in order', async () => {
    const llm = new Scripted(plan({
      semanticQuery: 'detective story, but not too dark', avoid: ['too dark', 'Dark', 'long', 'nothing scary', 'mara voss'],
      filters: { genres: ['Comedy'], notGenres: ['cartoons', 'Comedy', 'Superhero'] },
    }));
    // A genre the library does not know is avoided as a theme. Lengths and people have filters.
    expect(await planPrompt('x', llm, v)).toEqual(plan({ semanticQuery: 'detective story', avoid: ['dark', 'scary', 'superhero'], filters: { genres: ['Comedy'], notGenres: ['Animation'], notPeople: ['Mara Voss'] } }));
  });
  it('leaves out only people the library names, and does not look for them as well', async () => {
    const llm = new Scripted(plan({ filters: { genres: ['Comedy'], people: ['Mara Voss', 'Nobody Here'], notPeople: ['mara voss', 'Nobody Here'] } }));
    expect(await planPrompt('x', llm, v)).toEqual(plan({ filters: { genres: ['Comedy'], notPeople: ['Mara Voss'] } }));
  });
  it('asks for every field, and has no defaults in what it sends', async () => {
    let sent: { system: string; schema: z.ZodType } | undefined;
    const llm = new Scripted();
    llm.chatJson = async (request) => {
      sent = request as unknown as typeof sent;
      return request.schema.parse(plan({}));
    };
    await planPrompt('x', llm, v);
    const text = JSON.stringify(z.toJSONSchema(sent?.schema as z.ZodType));
    expect(text).toMatch(/"required":\[[^\]]*"avoid"/);
    expect(text).toMatch(/"required":\[[^\]]*"notGenres"/);
    expect(text).toMatch(/"required":\[[^\]]*"notPeople"/);
    expect(text).not.toContain('"default"');
    expect(sent?.system).toContain('notGenres');
  });
  it('tries once more, then gives up', async () => {
    const once = new Scripted({}, plan({}));
    expect(await planPrompt('x', once, v)).toEqual(plan({}));
    const never = new Scripted({}, {}, {});
    expect(await planPrompt('x', never, v)).toBeUndefined();
    expect(never.asked).toBe(2);
  });
});
