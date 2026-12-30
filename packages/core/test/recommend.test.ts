import { existsSync } from 'node:fs';
import { FakeAiProvider, FakeEmbedder } from '@jellymind/ai';
import { DuckDbStore } from '@jellymind/store-duckdb';
import { describe, expect, it, vi } from 'vitest';
import { Core, type IndexItem, type Taste } from '../src/index.ts';
import { between, cluster, clustering, dot } from '../src/vectors.ts';
import { ftsExtension, item } from './library.ts';

const KINDS: [string, string[], string][] = [
  ['space', ['Sci-fi'], 'astronaut rocket planet orbit crew spaceship'],
  ['heist', ['Crime'], 'thieves vault bank robbery safe plan'],
  ['bakery', ['Comedy'], 'baker bread village cake oven romance'],
];
const LIBRARY: IndexItem[] = KINDS.flatMap(([kind, genres, words]) =>
  Array.from({ length: 12 }, (_, i) => item(`${kind}${i}`, `${kind} ${i}`, { genres, year: 1990 + i, rating: 5 + i / 4, overview: `${words} number${i}` })));
const open = async (llm?: FakeAiProvider, onThemes?: () => void) => {
  const c = await Core.open({
    store: await DuckDbStore.open({ path: ':memory:', ftsExtension }), embedders: [new FakeEmbedder()], llm, ...(onThemes ? { onThemes } : {}),
  });
  await c.put(LIBRARY);
  await c.settle(LIBRARY.map((i) => i.id));
  await c.embedded();
  return c;
};
const kinds = (ids: string[]) => new Set(ids.map((i) => i.replace(/\d+/, '')));
const taste = (more: Partial<Taste> = {}): Taste => ({ liked: [], disliked: [], exclude: [], seeds: [], ...more });

it('groups directions the same way every time', () => {
  const v = [[1, 0], [0.99, 0.14], [0, 1], [0.14, 0.99]];
  const groups = cluster(v, 2).map((c) => c.members.join()).toSorted();
  expect(groups).toEqual(['0,1', '2,3']);
  expect(cluster(v, 2)).toEqual(cluster(v, 2));
  expect(cluster([], 3)).toEqual([]);
});

it('groups thousands of titles without holding everybody else up', async () => {
  const size = 96;
  // Any numbers do, as long as they are the same on every run.
  const vectors = Array.from({ length: 1500 }, (_, i) => {
    const v = Array.from({ length: size }, (_x, j) => Math.sin(i * 12.9898 + j * 78.233 + (i % 7) * j));
    const length = Math.sqrt(dot(v, v));
    return v.map((x) => x / length);
  });
  let turns = 0;
  const others = setInterval(() => turns++, 1);
  const groups = await between(clustering(vectors, 30), new AbortController().signal, 2);
  clearInterval(others);
  expect(turns).toBeGreaterThan(5);
  expect(groups).toEqual(cluster(vectors, 30));
  await expect(between(clustering(vectors, 30), AbortSignal.abort(new Error('closing')), 1)).rejects.toThrow('closing');
});
it('multiplies vectors of any length', () => {
  for (const n of [0, 1, 3, 4, 7]) expect(dot(Array.from({ length: n }, (_, i) => i + 1), Array.from({ length: n }, () => 2))).toBe(n * (n + 1));
});

describe.skipIf(!existsSync(ftsExtension))('recommendations', () => {
  it('picks what is like the liked titles, says which, and leaves out the excluded', async () => {
    const c = await open();
    const home = await c.home(taste({ liked: [{ id: 'space1', weight: 3 }, { id: 'space2', weight: 1 }], exclude: ['space1', 'space2'] }));
    const first = home?.picks.slice(0, 8) ?? [];
    expect(kinds(first.map((p) => p.id))).toEqual(new Set(['space']));
    expect(first.every((p) => p.because?.startsWith('space'))).toBe(true);
    expect(home?.picks.map((p) => p.id)).not.toContain('space1');
    expect(home?.themes[0]?.items[0]).toMatch(/^space/);
    await c.close();
  });
  it('does not give a liked title that may be picked as its own reason', async () => {
    const c = await open();
    // Saved and not watched: liked, and not left out.
    const home = await c.home(taste({ liked: [{ id: 'space1', weight: 3, saved: true }, { id: 'space2', weight: 1 }], exclude: ['space2'] }));
    const own = home?.picks.find((p) => p.id === 'space1');
    expect(own).toBeDefined();
    expect(own?.because).toBe('space2');
    await c.close();
  });
  it('serves several interests, and turns away from what was turned down', async () => {
    const c = await open();
    const liked = ['space1', 'space2', 'space3', 'space4', 'heist1', 'heist2', 'heist3', 'heist4'].map((id) => ({ id, weight: 1 }));
    const home = await c.home(taste({ liked, exclude: liked.map((l) => l.id) }));
    const top = (home?.picks ?? []).slice(0, 12).map((p) => p.id);
    expect(top.filter((t) => t.startsWith('space')).length).toBeGreaterThan(2);
    expect(top.filter((t) => t.startsWith('heist')).length).toBeGreaterThan(2);
    const after = await c.home(taste({ liked, disliked: [{ id: 'heist5', weight: 1 }], exclude: ['heist5'] }));
    expect(after?.fit['heist6']).toBeLessThan(home?.fit['heist6'] ?? 0);
    await c.close();
  });
  it('starts with what is well rated when nothing is known about the viewer', async () => {
    const c = await open();
    const home = await c.home(taste());
    expect(home?.picks[0]?.id).toMatch(/11$/);
    expect(home?.picks[0]).not.toHaveProperty('because');
    await c.close();
  });
  it('makes one row per seed, and not two about the same thing', async () => {
    const c = await open();
    const home = await c.home(taste({ seeds: ['space1', 'space2', 'heist1'] }));
    expect(home?.because.map((b) => b.seed)).toEqual(['space1', 'heist1']);
    expect(kinds(home?.because[0]?.items.slice(0, 5) ?? [])).toEqual(new Set(['space']));
    await c.close();
  });
  it('groups the library into themes named by genre, and keeps them as it grows a little', async () => {
    const c = await open();
    const themes = await c.themes();
    expect(themes.length).toBeGreaterThan(0);
    for (const t of themes) expect(t).toMatchObject({ written: false, name: expect.stringMatching(/Sci-fi|Crime|Comedy/) });
    expect(new Set(themes.map((t) => t.name)).size).toBe(themes.length);
    await c.put([item('space99', 'space 99', { genres: ['Sci-fi'], overview: 'rocket' })]);
    await c.settle([...LIBRARY.map((i) => i.id), 'space99']);
    await c.embedded();
    expect(await c.themes()).toEqual(themes);
    await c.close();
  });
  it('groups the library once it is learned, before anyone asks', async () => {
    const store = await DuckDbStore.open({ path: ':memory:', ftsExtension });
    const c = await Core.open({ store, embedders: [new FakeEmbedder()] });
    await c.put(LIBRARY);
    await c.settle(LIBRARY.map((i) => i.id));
    await c.embedded();
    await vi.waitFor(async () => expect(JSON.parse((await store.getState('themes')) ?? '{}')).toMatchObject({ titles: LIBRARY.length }));
    await c.close();
  });
  it('reads the vectors once, and adds what is learned later', async () => {
    const store = await DuckDbStore.open({ path: ':memory:', ftsExtension });
    const read = vi.spyOn(store, 'vectors');
    const c = await Core.open({ store, embedders: [new FakeEmbedder()] });
    await c.put(LIBRARY);
    await c.settle(LIBRARY.map((i) => i.id));
    await c.embedded();
    await c.themes();
    // Many more episodes than are learned at a time, and one movie.
    const more = [...Array.from({ length: 40 }, (_, i) => item(`e${i}`, `episode ${i}`, { type: 'Episode', seriesId: 'space1' })), item('space99', 'space 99', { overview: 'rocket orbit' })];
    await c.put(more);
    await c.settle([...LIBRARY, ...more].map((i) => i.id));
    await c.titleVectors();
    read.mockClear();
    await c.embedded();
    expect([...((await c.titleVectors())?.map.keys() ?? [])].toSorted()).toEqual([...LIBRARY.map((i) => i.id), 'space99'].toSorted());
    expect((await c.similar('space99')).length).toBeGreaterThan(0);
    expect(read).not.toHaveBeenCalled();
    await c.close();
  });
  it('lets a language model name them, and refuses a name that is only a genre', async () => {
    class Namer extends FakeAiProvider {
      names = ['Crime', 'Trouble in orbit', 'Bread and butter', 'Vaults and villains'];
      override chatJson: FakeAiProvider['chatJson'] = async ({ name, schema }) =>
        schema.parse(name === 'theme' ? { name: this.names.shift() ?? 'Crime', description: 'Alike.' } : { fits: [] });
    }
    const told = vi.fn();
    const c = await open(new Namer(), told);
    const before = await c.themes();
    await vi.waitFor(() => expect(told).toHaveBeenCalled());
    const after = await c.themes();
    expect(after.map((t) => t.id)).toEqual(before.map((t) => t.id));
    expect(after[0]?.written).toBe(false);
    expect(after[1]).toMatchObject({ name: 'Trouble in orbit', written: true });
    await c.close();
  });
});
