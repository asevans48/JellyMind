import { EMPTY_PLAN, QueryPlanSchema, type QueryPlan } from '@jellymind/contracts';
import { readPrompt, TitleIndex, type PlanAnswer } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import { LIBRARY, LISTS, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { ask, inMemory, LibraryService, Overlay, think, titlesFor, type Limits, type Mind } from '@jellymind/viewer';
import { afterAll, beforeAll, expect, it } from 'vitest';

let mock: MockJellyfin;
let library: LibraryService;
const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
beforeAll(async () => {
  mock = await new MockJellyfin().start();
  const client = new JellyfinClient(
    { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false },
    { deviceId: 't', deviceName: 't', version: '0' },
  );
  await client.connect();
  library = new LibraryService(client, { marks: new Overlay(inMemory()) });
  await library.load();
});
afterAll(() => mock.stop());

/** Reads for real, and records what it was asked to find. */
function stub(over: { llm?: QueryPlan; answer?: Partial<PlanAnswer> } = {}) {
  const asked: ({ plan: QueryPlan } & Limits)[] = [];
  const mind: Mind = {
    thinks: over.llm !== undefined,
    read: async (text, lists) => readPrompt(text, { genres: ['Drama', 'Comedy'], people: new Map(), titles: new TitleIndex([]), lists }, new Date()),
    plan: async () => over.llm,
    find: async (plan, options) => {
      asked.push({ plan, ...options });
      return { titles: [], episodes: [], meaning: true, ...over.answer } as PlanAnswer;
    },
  };
  return { mind, asked };
}

it('leaves out what this device knows was watched', async () => {
  await library.setPlayed(id('Low Tide'), true);
  const m = stub();
  await ask(m.mind, library, 'unwatched drama');
  expect(m.asked[0]?.not).toContain(id('Low Tide'));
  expect(m.asked[0]?.plan.filters.genres).toEqual(['Drama']);
});

it('looks only in saved titles, and only in a named list', async () => {
  await library.setFavourite(id('Night Ferry'), true);
  const m = stub();
  await ask(m.mind, library, 'drama from my list');
  expect(m.asked[0]?.only).toContain(id('Night Ferry'));
  const list = LISTS[0];
  await ask(m.mind, library, '', { plan: { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, list: list?.Name ?? '' } } });
  expect(m.asked[1]?.only?.length).toBeGreaterThan(0);
});

it('offers to start a named title, and says when the name was a guess', async () => {
  const play: QueryPlan = { ...EMPTY_PLAN, intent: 'play', referenceTitle: 'night fery' };
  for (const [score, certain] of [[1, true], [0.5, false]] as const) {
    const m = stub({ answer: { reference: { id: id('Night Ferry'), score } } as Partial<PlanAnswer> });
    const found = await ask(m.mind, library, '', { plan: play });
    expect(found.start).toMatchObject({ certain, card: { title: 'Night Ferry' } });
    expect(found.titles.map((t) => t.card.title)).toEqual(['Night Ferry']);
    expect(found.plan.referenceTitle).toBe('Night Ferry');
  }
});

it('asks the language model only when unsure, and keeps quiet when it agrees', async () => {
  const words = 'something gentle for a rainy evening';
  expect((await ask(stub().mind, library, words)).sure).toBe(true);
  expect(await think(stub().mind, library, words)).toBeUndefined();
  const comedy: QueryPlan = { ...EMPTY_PLAN, semanticQuery: 'gentle', filters: { ...EMPTY_PLAN.filters, genres: ['Comedy'] } };
  const m = stub({ llm: comedy });
  expect((await ask(m.mind, library, words)).sure).toBe(false);
  expect((await think(m.mind, library, words))?.plan.filters.genres).toEqual(['Comedy']);
  expect(await think(stub({ llm: { ...EMPTY_PLAN, semanticQuery: 'rain' } }).mind, library, words)).toBeUndefined();
});

it('tells the index which titles the viewer put under a genre, or took off it', async () => {
  const plain = stub();
  await ask(plain.mind, library, 'drama');
  expect(plain.asked[0]).not.toHaveProperty('also');
  const drama = library.titles().find((t) => t.genres.includes('Drama') && !t.genres.includes('Comedy'));
  const other = library.titles().find((t) => !t.genres.includes('Drama') && !t.genres.includes('Comedy'));
  await library.setGenre(drama?.id ?? '', 'Drama', false);
  await library.setGenre(other?.id ?? '', 'Drama', true);
  const m = stub();
  await ask(m.mind, library, 'drama');
  expect(m.asked[0]).toMatchObject({ also: [other?.id], not: [drama?.id] });
  await titlesFor(m.mind, 'drama', library.titles());
  expect(m.asked[1]).toMatchObject({ also: [other?.id], not: [drama?.id] });
  // Of two genres both have to be there.
  await ask(m.mind, library, '', { plan: { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Drama', 'Comedy'] } } });
  expect(m.asked[2]?.also).toBeUndefined();
  await library.clearGenres();
});

it('narrows what was asked before', async () => {
  const m = stub();
  const first = await ask(m.mind, library, 'drama');
  await ask(m.mind, library, 'under 2 hours', { before: first.plan });
  expect(m.asked[1]?.plan.filters).toMatchObject({ genres: ['Drama'], maxRuntimeMinutes: 120 });
});

it('goes by the genres the viewer changed when it leaves one out', async () => {
  const drama = library.titles().find((t) => t.genres.includes('Drama') && !t.genres.includes('Comedy'));
  const other = library.titles().find((t) => !t.genres.includes('Drama') && !t.genres.includes('Comedy'));
  await library.setGenre(drama?.id ?? '', 'Drama', false);
  await library.setGenre(other?.id ?? '', 'Drama', true);
  const m = stub();
  await ask(m.mind, library, 'no drama');
  expect(m.asked[0]).toMatchObject({ also: [drama?.id], not: [other?.id], plan: { filters: { notGenres: ['Drama'] } } });
  await library.clearGenres();
});

it('narrows with what is not wanted, and shows it', async () => {
  const m = stub({ answer: { leftOut: { genres: true, meaning: true } } });
  const first = await ask(m.mind, library, 'under 2 hours');
  const then = await ask(m.mind, library, 'no comedies, nothing sad', { before: first.plan });
  expect(then.plan).toMatchObject({ avoid: ['sad'], filters: { notGenres: ['Comedy'], maxRuntimeMinutes: 120 } });
  expect(then).not.toHaveProperty('unmet');
});
it('does not claim to have left out what the index could not', async () => {
  const words = 'no comedies, nothing sad';
  const noModel = await ask(stub({ answer: { leftOut: { genres: true, meaning: false } } }).mind, library, words);
  // One that left genres out, but did not know of people yet.
  const genresOnly = stub({ answer: { leftOut: { genres: true, meaning: true } } });
  const both = { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, notGenres: ['Comedy'], notPeople: ['Mara Voss'] } };
  expect(await ask(genresOnly.mind, library, '', { plan: both })).toMatchObject({ unmet: ['Mara Voss'], plan: { filters: { notGenres: ['Comedy'], notPeople: [] } } });
  expect(noModel).toMatchObject({ unmet: ['sad'], plan: { avoid: [], filters: { notGenres: ['Comedy'] } } });
  // A JellyMind server from before this drops what it does not know, and says nothing of it.
  const old = await ask(stub().mind, library, words);
  expect(old).toMatchObject({ unmet: ['Comedy', 'sad'], plan: { avoid: [], filters: { notGenres: [] } } });
});
it('takes a plan from before something could be left out', async () => {
  const { avoid: _, filters: { notGenres: __, notPeople: ___, ...filters }, ...rest } = EMPTY_PLAN;
  const older = { ...rest, filters: { ...filters, genres: ['Drama'] } } as unknown as QueryPlan;
  const m = stub({ answer: { leftOut: { genres: true, meaning: true } } });
  expect((await ask(m.mind, library, '', { plan: older })).plan).toMatchObject({ avoid: [], filters: { genres: ['Drama'], notGenres: [] } });
  expect((await ask(m.mind, library, 'no comedies', { before: older })).plan.filters).toMatchObject({ genres: ['Drama'], notGenres: ['Comedy'] });
  expect(QueryPlanSchema.parse(older)).toEqual({ ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Drama'] } });
});
