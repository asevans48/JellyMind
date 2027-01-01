import { existsSync } from 'node:fs';
import { AiError, FakeAiProvider, FakeEmbedder, Gate, recogniserFor } from '@jellymind/ai';
import { DuckDbStore } from '@jellymind/store-duckdb';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import { Core, TitleIndex, documentText, type IndexItem } from '../src/index.ts';
import { ftsExtension, item, LIBRARY } from './library.ts';

async function core(options: { embedders?: FakeEmbedder[]; items?: IndexItem[]; llm?: never } = {}) {
  const c = await Core.open({ store: await DuckDbStore.open({ path: ':memory:', ftsExtension }), embedders: options.embedders ?? [new FakeEmbedder()] });
  const items = options.items ?? LIBRARY;
  await c.put(items);
  await c.settle(items.map((i) => i.id));
  return c;
}
const ids = (found: { id: string }[]) => found.map((f) => f.id);

describe('names', () => {
  const names = new TitleIndex(LIBRARY);
  const first = (s: string) => names.find(s)[0];
  it('finds a title whatever the case, article, accents or punctuation', () => {
    for (const s of ['long orbit', 'THE LONG ORBIT', 'the long órbit!']) expect(first(s)).toMatchObject({ item: { id: 'orbit' }, score: 1 });
  });
  it('allows for slips, and says how sure it is', () => {
    expect(first('holow pine')?.item.id).toBe('pines');
    expect(first('night fery')?.score).toBeGreaterThan(0.6);
    expect(first('night')?.score).toBeGreaterThanOrEqual(0.9);
    expect(names.find('something else entirely')).toEqual([]);
  });
});

describe('what the model reads', () => {
  it('describes an episode by its series', () => {
    expect(documentText(LIBRARY[6] as IndexItem)).toBe('Frost Line. Episode of Hollow Pines. Footprints lead to the quarry.');
    expect(documentText(LIBRARY[0] as IndexItem)).toMatch(/^The Long Orbit \(2021\)\. Movie\. Sci-fi, Drama\. A relay.*With Mara Voss\.$/);
  });
});

describe.skipIf(!existsSync(ftsExtension))('core', () => {
  it('closes at once while it is learning the library', async () => {
    const c = await core();
    const started = performance.now();
    await c.close();
    expect(performance.now() - started).toBeLessThan(3000);
  });
  it('finds by plot, name and person, and says why', async () => {
    const c = await core();
    await c.embedded();
    const plot = await c.search('passenger lost between harbours');
    expect(plot.meaning).toBe(true);
    expect(ids(plot.titles).slice(0, 2).toSorted()).toEqual(['ferry', 'tide']);
    expect((await c.search('low tide')).titles[0]).toMatchObject({ id: 'tide', why: expect.arrayContaining(['title']) });
    const person = await c.search('mara voss');
    expect(ids(person.titles).slice(0, 2).toSorted()).toEqual(['ferry', 'orbit']);
    expect(person.titles[0]).toMatchObject({ person: 'Mara Voss' });
    await c.close();
  });
  it('keeps to the filter, even for an exact name', async () => {
    const c = await core();
    await c.embedded();
    const found = await c.search('night ferry', { filter: { genres: ['Sci-fi'] } });
    expect(ids(found.titles).toSorted()).toEqual(['orbit', 'sun']);
    expect(ids((await c.search('ranger', { filter: { types: ['Series'] } })).titles)).toEqual(['pines']);
    await c.close();
  });
  it('counts titles that the viewer put under a genre, with words and without', async () => {
    const c = await core();
    await c.embedded();
    const sciFi = { ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Sci-fi'] } };
    expect(ids((await c.find(sciFi)).titles).toSorted()).toEqual(['orbit', 'sun']);
    expect(ids((await c.find(sciFi, { also: ['ferry'], not: ['sun'] })).titles).toSorted()).toEqual(['ferry', 'orbit']);
    const words = { ...sciFi, semanticQuery: 'a passenger lost between harbours' };
    expect(ids((await c.find(words)).titles)).not.toContain('ferry');
    expect(ids((await c.find(words, { also: ['ferry'] })).titles)[0]).toBe('ferry');
    // The rest of the filter holds for those as well.
    expect(ids((await c.find({ ...sciFi, filters: { ...sciFi.filters, types: ['Series'] } }, { also: ['ferry'] })).titles)).not.toContain('ferry');
    // What the model reads of a title has nothing of it.
    expect(c.items.get('ferry')?.genres).not.toContain('Sci-fi');
    await c.close();
  });
  describe('leaving things out', () => {
    const more = [
      ...LIBRARY, item('circus', 'Sawdust', { overview: 'Clowns run a travelling circus by the harbours.', rating: 9 }),
      item('gang', 'Red Noses', { overview: 'A gang of clowns robs a bank near the harbours.', rating: 8 }), item('boat', 'Slipway', { overview: 'Two brothers build a boat near the harbours.', rating: 7 }),
    ];
    const plan = (over: Partial<QueryPlan>, filters: Partial<QueryPlan['filters']> = {}): QueryPlan => ({ ...EMPTY_PLAN, ...over, filters: { ...EMPTY_PLAN.filters, ...filters } });
    it('leaves out a genre with words, without, and beside a title', async () => {
      const c = await core();
      await c.embedded();
      const mystery = { notGenres: ['Mystery'] };
      expect(ids((await c.find(plan({}, mystery))).titles).toSorted()).toEqual(['keys', 'orbit', 'sun']);
      const words = await c.find(plan({ semanticQuery: 'a passenger lost between harbours' }, mystery));
      expect(ids(words.titles).toSorted()).toEqual(['keys', 'orbit', 'sun']);
      expect(words.leftOut).toEqual({ genres: true, people: true, meaning: true });
      expect(ids((await c.find(plan({ intent: 'similar_to', referenceTitle: 'Low Tide' }, mystery))).titles).toSorted()).toEqual(['keys', 'orbit', 'sun']);
      await c.close();
    });
    it('leaves out the episodes of a show as well, which list no genres', async () => {
      const c = await core();
      await c.embedded();
      const words = { semanticQuery: 'footprints quarry' };
      expect(ids((await c.find(plan(words, { notGenres: ['Comedy'] }))).episodes)).toEqual(['frost']);
      expect(ids((await c.find(plan(words, { notGenres: ['Mystery'] }))).episodes)).toEqual([]);
      expect(ids((await c.find(plan({}, { types: ['Episode'], notGenres: ['Mystery'] }))).titles)).toEqual([]);
      // Unless the viewer took the genre off the show. The same the other way round.
      expect(ids((await c.find(plan(words, { notGenres: ['Mystery'] }), { also: ['pines'] })).episodes)).toEqual(['frost']);
      expect(ids((await c.find(plan(words, { notGenres: ['Comedy'] }), { not: ['pines'] })).episodes)).toEqual([]);
      await c.close();
    });
    it('leaves out people with words, without, and beside a title, with the episodes of their shows', async () => {
      const cast = LIBRARY.map((i) => (i.id === 'pines' ? { ...i, people: ['Ada Ferro'] } : i));
      const c = await core({ items: cast });
      await c.embedded();
      const voss = { notPeople: ['Mara Voss'] };
      const has = (found: { id: string }[]) => ids(found).filter((id) => c.items.get(id)?.people.includes('Mara Voss'));
      for (const p of [plan({}), plan({ semanticQuery: 'a passenger lost between harbours' }), plan({ lexicalQuery: 'voss' }), plan({ intent: 'similar_to', referenceTitle: 'Low Tide' })]) {
        expect(has((await c.find(p)).titles)).not.toEqual([]);
        const without = await c.find({ ...p, filters: { ...p.filters, ...voss } });
        expect(has(without.titles)).toEqual([]);
        expect(without.leftOut?.people).toBe(true);
      }
      const words = { semanticQuery: 'footprints quarry' };
      expect(ids((await c.find(plan(words, voss))).episodes)).toEqual(['frost']);
      expect(ids((await c.find(plan(words, { notPeople: ['Ada Ferro'] }))).episodes)).toEqual([]);
      // A genre changed by hand says nothing about who is in it.
      expect(ids((await c.find(plan({}, { notGenres: ['Mystery'], ...voss }), { also: ['ferry', 'tide'] })).titles)).not.toContain('ferry');
      await c.close();
    });
    it('goes by what the viewer changed by hand', async () => {
      const c = await core();
      await c.embedded();
      for (const semanticQuery of [null, 'a passenger lost between harbours']) {
        const found = ids((await c.find(plan({ semanticQuery }, { notGenres: ['Mystery'] }), { also: ['tide'], not: ['sun'] })).titles);
        expect(found.toSorted()).toEqual(['keys', 'orbit', 'tide']);
      }
      await c.close();
    });
    it('steers away from a theme, and drops what is about little else', async () => {
      const c = await core({ items: more });
      await c.embedded();
      const harbours = { semanticQuery: 'near the harbours' };
      expect(ids((await c.find(plan(harbours))).titles)).toEqual(expect.arrayContaining(['circus', 'gang', 'boat']));
      const without = await c.find(plan({ ...harbours, avoid: ['clowns'] }));
      expect(without.leftOut).toEqual({ genres: true, people: true, meaning: true });
      expect(ids(without.titles)[0]).toBe('boat');
      expect(ids(without.titles).slice(0, 3)).not.toContain('circus');
      // With nothing else asked for, the order stays.
      expect(ids((await c.find(plan({}))).titles).slice(0, 3)).toEqual(['circus', 'gang', 'boat']);
      expect(ids((await c.find(plan({ avoid: ['clowns'] }))).titles)[0]).toBe('boat');
      expect(ids((await c.find(plan({ intent: 'similar_to', referenceTitle: 'Slipway', avoid: ['clowns'] }))).titles)).not.toContain('circus');
      await c.close();
    });
    it('says that it cannot go by meaning without an embedder, and still leaves out the genre', async () => {
      const c = await core({ embedders: [] });
      for (const semanticQuery of [null, 'harbours']) {
        const found = await c.find(plan({ semanticQuery, avoid: ['scary'] }, { notGenres: ['Sci-fi'] }));
        expect(found.leftOut).toEqual({ genres: true, people: true, meaning: false });
        expect(ids(found.titles)).not.toContain('sun');
      }
      await c.close();
    });
  });
  it('offers episodes only when their own words match', async () => {
    const c = await core();
    await c.embedded();
    expect(ids((await c.search('footprints quarry')).episodes)).toEqual(['frost']);
    expect((await c.search('comedy about flatmates')).episodes).toEqual([]);
    await c.close();
  });
  it('lets a viewer in between the texts it learns, and says when speech is busy', async () => {
    const order: string[] = [];
    const slow = new FakeEmbedder();
    const embed = slow.embed.bind(slow);
    slow.embed = async (texts, kind?: string) => {
      order.push(`${kind} ${texts.length}`);
      await new Promise((r) => setTimeout(r, 20));
      return embed(texts);
    };
    const gate = new Gate({ machine: () => ({ cores: 4, free: 8e9 }), waits: { speech: 50 } });
    const hearing = recogniserFor(undefined, async () => ({ name: 'slow', transcribe: () => new Promise<string>((r) => setTimeout(() => r('hello'), 200)) }));
    const c = await Core.open({ store: await DuckDbStore.open({ path: ':memory:', ftsExtension }), embedders: [slow], recogniser: hearing, gate });
    await c.put(LIBRARY);
    await c.settle(LIBRARY.map((i) => i.id));
    await c.embedded();
    expect(order).toEqual(LIBRARY.map(() => 'document 1'));
    const tone = Float32Array.from({ length: 16_000 }, (_, i) => 0.3 * Math.sin(i / 10));
    const [first, second] = await Promise.allSettled([c.hear(tone, undefined, undefined, 'a'), c.hear(tone, undefined, undefined, 'b')]);
    expect(first).toMatchObject({ value: 'hello' });
    expect(second).toMatchObject({ reason: { kind: 'busy', message: expect.stringContaining('Try again') } });
    await c.close();
  });
  it('works without any embedder', async () => {
    const c = await core({ embedders: [] });
    const found = await c.search('passenger harbours');
    expect(found.meaning).toBe(false);
    expect(ids(found.titles)).toEqual(expect.arrayContaining(['ferry', 'tide']));
    expect(ids(await c.similar('orbit'))[0]).toBe('sun');
    await c.close();
  });
  it('uses the next embedder while the first is off', async () => {
    const [server, local] = [new FakeEmbedder('server', 32), new FakeEmbedder('local')];
    server.broken = true;
    const c = await core({ embedders: [server, local] });
    await vi.waitFor(() => expect(c.status().embedders[1]?.done).toBe(LIBRARY.length));
    expect(c.status().embedders[0]).toMatchObject({ done: 0, working: true });
    expect((await c.search('passenger harbours')).meaning).toBe(true);
    await c.close();
  });
  it('finds similar titles, and lets an episode stand for its series', async () => {
    const c = await core();
    await c.embedded();
    expect(ids(await c.similar('orbit'))[0]).toBe('sun');
    expect(ids(await c.similar('ferry'))[0]).toBe('tide');
    const like = ids(await c.similar('frost'));
    expect(like).not.toContain('pines');
    expect(like.length).toBeGreaterThan(0);
    await c.close();
  });
  it('knows what stands out as like a title, and that nothing does where all are alike', async () => {
    const boats = ['Ferry', 'Harbour', 'Lighthouse', 'Crew'].map((name, i) => item(`boat${i}`, name, { overview: 'A passenger boat with no crew drifts near the lighthouse and the harbours' }));
    const words = 'amber brick candle dragon ember falcon garden hammer island jungle kettle lantern meadow needle orchard pepper quarry ribbon saddle timber'.split(' ');
    const others = words.map((w, i) => item(`other${i}`, w, { overview: `${w} ${words[(i + 7) % 20]} ${words[(i + 11) % 20]}` }));
    const c = await core({ items: [...boats, ...others] });
    await c.embedded();
    const near = await c.standouts('boat0', 1.5);
    expect(ids(near ?? []).toSorted()).toEqual(['boat1', 'boat2', 'boat3']);
    expect(near?.every((f) => f.score > 2)).toBe(true);
    expect(await c.standouts('boat0', 1.5, new Set(['boat0', 'boat2', ...others.map((o) => o.id)]))).toMatchObject([{ id: 'boat2' }]);
    expect(await c.standouts('boat0', 1.5, new Set(['boat1']))).toBeUndefined();
    expect(await c.standouts('gone', 1.5)).toBeUndefined();
    await c.close();
    const same = await core({ items: boats });
    await same.embedded();
    expect((await same.standouts('boat0', 1))?.length).toBeLessThan(3);
    await same.close();
    const without = await core({ embedders: [] });
    expect(await without.standouts('orbit', 1)).toBeUndefined();
    await without.close();
  });
  it('embeds only what changed, and forgets what is gone', async () => {
    const e = new FakeEmbedder();
    const c = await core({ embedders: [e] });
    await c.embedded();
    const before = e.calls;
    const next = LIBRARY.filter((i) => i.id !== 'keys').map((i) => (i.id === 'sun' ? { ...i, overview: 'Now about whales.' } : i));
    expect(await c.put(next)).toBe(1);
    await c.settle(next.map((i) => i.id));
    await c.embedded();
    expect(e.calls).toBe(before + 1);
    expect(ids((await c.search('whales')).titles)[0]).toBe('sun');
    expect(ids((await c.search('flatmates')).titles)).not.toContain('keys');
    expect(c.status()).toMatchObject({ items: 6, embedders: [{ done: 6, working: false }] });
    await c.close();
  });
  it('carries out a plan within the viewer\'s own limits', async () => {
    const c = await core({ items: LIBRARY.map((i, n) => ({ ...i, rating: 5 + n / 2, runtime: 3600 + n * 1200 })) });
    await c.embedded();
    const ask = async (text: string, more: Parameters<typeof c.find>[1] = {}) => ids((await c.find(c.read(text, []).plan, more)).titles);
    expect(await ask('mystery')).toEqual(['pines', 'tide', 'ferry']);
    expect(await ask('mystery', { not: ['pines'], only: ['pines', 'ferry'] })).toEqual(['ferry']);
    expect(await ask('mysteries under 2 hours')).toEqual(['tide', 'ferry']);
    expect(await ask('the shortest mystery')).toEqual(['ferry', 'tide', 'pines']);
    expect((await ask('a passenger vanishes, unwatched', { not: ['ferry'] }))[0]).toBe('tide');
    expect((await ask('like low tide'))[0]).toBe('ferry');
    expect(await ask('something like low tide from before 2019', {})).toBeDefined();
    expect((await c.find(c.read('play low tid').plan)).reference).toMatchObject({ id: 'tide' });
    expect(await c.plan('anything')).toBeUndefined();
    await c.close();
  });
});

describe.skipIf(!existsSync(ftsExtension))('genres matched by the language model', () => {
  /** Finds a Western in Second Sun, and only some of one in The Long Orbit. */
  class Sorter extends FakeAiProvider {
    asked: string[] = [];
    failing = new Map<string, AiError>();
    hold: Promise<void> | undefined;
    override chatJson: FakeAiProvider['chatJson'] = async ({ user, name, schema, signal }) => {
      if (name !== 'genres') throw new AiError('bad-reply', 'not this one');
      this.asked.push(user);
      if (this.hold) await Promise.race([this.hold, new Promise((_, no) => signal?.addEventListener('abort', () => no(signal.reason)))]);
      for (const [title, e] of this.failing) if (user.startsWith(title)) throw e;
      return schema.parse({ fits: user.startsWith('Second Sun') ? [{ genre: 'Western', score: 8 }, { genre: 'War', score: 5 }] : user.startsWith('The Long') ? [{ genre: 'Western', score: 6 }] : [] });
    };
  }
  const open = async (llm: Sorter, store?: DuckDbStore) => {
    const embedder = new FakeEmbedder();
    const c = await Core.open({ store: store ?? (await DuckDbStore.open({ path: ':memory:', ftsExtension })), embedders: [embedder], llm });
    await c.put(LIBRARY);
    await c.settle(LIBRARY.map((i) => i.id));
    await c.embedded();
    return { c, embedder };
  };
  it('lists a title under them, beside its own, and finds it by them', async () => {
    const llm = new Sorter();
    const { c, embedder } = await open(llm);
    const learned = embedder.calls;
    await c.sorted();
    expect(c.items.get('sun')).toMatchObject({ genres: ['Sci-fi', 'Western'], matched: ['Western'] });
    expect(c.genres()).toEqual({ sun: ['Western'] });
    expect(c.genres(new Set(['orbit']))).toEqual({});
    expect(c.status()).toMatchObject({ matched: 1, sorted: { done: 6, total: 6 } });
    // An episode goes with its show, and nothing is learned a second time.
    expect(llm.asked).toHaveLength(6);
    expect(ids((await c.find({ ...EMPTY_PLAN, filters: { ...EMPTY_PLAN.filters, genres: ['Western'] } })).titles)).toEqual(['sun']);
    expect(ids((await c.store.lexical('western', {}, 5)))).toEqual(['sun']);
    await c.settle(LIBRARY.map((i) => i.id));
    await c.embedded();
    expect(embedder.calls).toBe(learned);
    expect((await c.titleVectors())?.map.size).toBe(6);
    await c.close();
  });
  it('asks again only about a title that changed', async () => {
    const llm = new Sorter();
    const { c } = await open(llm);
    await c.sorted();
    expect(await c.put(LIBRARY)).toBe(0);
    await c.put(LIBRARY.map((i) => (i.id === 'sun' ? { ...i, overview: 'Another story.' } : i)));
    expect(c.items.get('sun')?.genres).toEqual(['Sci-fi']);
    llm.asked = [];
    await c.settle(LIBRARY.map((i) => i.id));
    await c.sorted();
    expect(llm.asked).toHaveLength(1);
    expect(c.items.get('sun')?.genres).toEqual(['Sci-fi', 'Western']);
    await c.close();
  });
  it('goes on past an answer that makes no sense', async () => {
    const llm = new Sorter();
    llm.failing.set('The Long Orbit', new AiError('bad-reply', 'nonsense'));
    const { c } = await open(llm);
    await c.sorted();
    expect(c.status().sorted).toEqual({ done: 5, total: 6 });
    await c.close();
  });
  it('steps aside as soon as the viewer asks something', async () => {
    const llm = new Sorter();
    llm.hold = new Promise(() => {});
    const { c } = await open(llm);
    await vi.waitFor(() => expect(llm.asked).toHaveLength(1));
    await c.plan('something sad');
    await new Promise((r) => setTimeout(r, 50));
    expect(llm.asked).toHaveLength(1);
    // Closing does not wait for the quiet minute.
    await c.close();
  });
  it('does not hold a full server against a title', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const llm = new Sorter();
      const full = new AiError('http', 'full', 429);
      llm.failing.set('The Long Orbit', full);
      const { c } = await open(llm);
      for (let i = 0; i < 4; i++) {
        await vi.waitFor(() => expect(llm.asked.filter((a) => a.startsWith('The Long'))).toHaveLength(i + 1));
        await vi.advanceTimersByTimeAsync(31_000);
      }
      llm.failing.clear();
      await vi.advanceTimersByTimeAsync(61_000);
      await c.sorted();
      expect(c.status().sorted).toEqual({ done: 6, total: 6 });
      await c.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
