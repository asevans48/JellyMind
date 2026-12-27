import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FakeEmbedder } from '@jellymind/ai';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { describe, expect, it, vi } from 'vitest';
import { Core, TitleIndex, documentText, type IndexItem } from '../src/index.ts';

export const ftsExtension = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
export const item = (id: string, title: string, more: Partial<IndexItem> = {}): IndexItem => ({
  id, type: 'Movie', title, genres: [], tags: [], people: [], studios: [], overview: '', collections: [], ...more,
});
export const LIBRARY = [
  item('orbit', 'The Long Orbit', { year: 2021, genres: ['Sci-fi', 'Drama'], people: ['Mara Voss'], overview: 'A relay engineer decodes a signal from an abandoned space probe.' }),
  item('sun', 'Second Sun', { year: 2018, genres: ['Sci-fi'], overview: 'Surveyors in space map a desert world and lose the signal home.' }),
  item('ferry', 'Night Ferry', { year: 2019, genres: ['Mystery'], people: ['Mara Voss'], overview: 'A passenger vanishes between two harbours.' }),
  item('tide', 'Low Tide', { year: 2020, genres: ['Mystery'], people: ['Ivo Lind'], overview: 'A lighthouse keeper finds a passenger boat with no crew near the harbours.' }),
  item('keys', 'Spare Keys', { year: 2022, genres: ['Comedy'], overview: 'Flatmates keep locking each other out.' }),
  item('pines', 'Hollow Pines', { type: 'Series', year: 2022, genres: ['Mystery'], overview: 'A ranger reopens an old case.' }),
  item('frost', 'Frost Line', { type: 'Episode', seriesId: 'pines', seriesTitle: 'Hollow Pines', season: 1, episode: 3, overview: 'Footprints lead to the quarry.' }),
];

export async function core(options: { embedders?: FakeEmbedder[]; items?: IndexItem[]; llm?: never } = {}) {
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
  it('offers episodes only when their own words match', async () => {
    const c = await core();
    await c.embedded();
    expect(ids((await c.search('footprints quarry')).episodes)).toEqual(['frost']);
    expect((await c.search('comedy about flatmates')).episodes).toEqual([]);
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
});
