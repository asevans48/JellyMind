import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelRow, IndexItem, SearchStore, StoredItem } from './index.ts';

const item = (id: string, title: string, more: Partial<IndexItem> = {}): IndexItem => ({
  id, type: 'Movie', title, genres: [], tags: [], people: [], studios: [], overview: '', collections: [], ...more,
});
const stored = (i: IndexItem, version = 1): StoredItem => ({ item: i, hash: `${i.id}:${version}`, text: `${i.title} ${i.overview} ${version}` });

const ITEMS = [
  item('a', 'The Long Orbit', {
    year: 2021, genres: ['Sci-fi', 'Drama'], people: ['Mara Voss', "Neil O'Hara"], runtime: 8040, rating: 8.1, tags: ['space'],
    overview: 'A relay engineer decodes a signal from an abandoned probe.', collections: ['c1'], tagline: 'Listen.',
    originalTitle: 'Die lange Umlaufbahn', studios: ['Northlight'], added: '2026-01-02T00:00:00.000Z',
  }),
  item('b', 'Night Ferry', { year: 2019, genres: ['Mystery'], people: ['Mara Voss'], runtime: 6720, rating: 7.4, overview: 'A passenger vanishes between two harbours.' }),
  item('c', 'Hollow Pines', { type: 'Series', year: 2022, genres: ['Mystery', 'Drama'], overview: 'A ranger reopens an old case.' }),
  item('d', 'Frost Line', { type: 'Episode', seriesId: 'c', seriesTitle: 'Hollow Pines', season: 1, episode: 3, overview: 'The ranger follows a signal.' }),
];

/**
 * The same expectations for every store. `open` must reopen the same data when called twice. `before` turns closed
 * data into what a version without the tables of viewers left behind.
 */
export function storeConformance(name: string, setup: () => Promise<{ open(): Promise<SearchStore>; before(): Promise<void>; clean(): Promise<void> }>): void {
  describe(`${name} as a search store`, () => {
    let env: Awaited<ReturnType<typeof setup>>;
    let store: SearchStore;
    const ids = (hits: { id: string }[]) => hits.map((h) => h.id);
    beforeEach(async () => {
      env = await setup();
      store = await env.open();
      await store.upsert(ITEMS.map((i) => stored(i)));
      await store.finish();
    });
    afterEach(async () => {
      await store.close();
      await env.clean();
    });

    it('gives back what was stored', async () => {
      expect((await store.all()).toSorted((x, y) => x.id.localeCompare(y.id))).toEqual(ITEMS);
      expect([...(await store.hashes())].toSorted()).toEqual(ITEMS.map((i) => [i.id, `${i.id}:1`]));
    });
    it('works when empty', async () => {
      await store.remove(['a', 'b', 'c', 'd']);
      await store.finish();
      expect(await store.all()).toEqual([]);
      expect(await store.lexical('ferry', {}, 5)).toEqual([]);
      expect(await store.nearest('m', [1, 0], {}, 5)).toEqual([]);
      expect(await store.coverage('m')).toEqual({ done: 0, total: 0 });
    });
    it('finds words in titles, plots, people, genres and other names', async () => {
      expect(ids(await store.lexical('ferry', {}, 5))).toEqual(['b']);
      expect(ids(await store.lexical('engineers decoding', {}, 5))).toEqual(['a']);
      expect(ids(await store.lexical('voss', {}, 5)).toSorted()).toEqual(['a', 'b']);
      expect(ids(await store.lexical('mystery', {}, 5)).toSorted()).toEqual(['b', 'c']);
      expect(ids(await store.lexical('umlaufbahn', {}, 5))).toEqual(['a']);
      expect(ids(await store.lexical('hollow pines', {}, 5)).toSorted()).toEqual(['c', 'd']);
    });
    it('ranks more matching words higher, and does not need all of them', async () => {
      expect((await store.lexical('signal from a probe in the ocean', {}, 5))[0]?.id).toBe('a');
    });
    it('treats every character as text', async () => {
      for (const odd of ["o'hara", '"; DROP TABLE items; --', 'a & | ! ( ) : * <->', '%', '', '\u{1F680}', "'"]) await store.lexical(odd, {}, 5);
      expect(ids(await store.lexical("o'hara", {}, 5))).toEqual(['a']);
      expect(await store.all()).toHaveLength(4);
    });
    it('filters', async () => {
      const found = async (filter: Parameters<SearchStore['lexical']>[1]) => ids(await store.lexical('voss ferry orbit pines ranger', filter, 9)).toSorted();
      expect(await found({})).toEqual(['a', 'b', 'c', 'd']);
      expect(await found({ types: ['Movie'] })).toEqual(['a', 'b']);
      expect(await found({ genres: ['drama'] })).toEqual(['a', 'c']);
      expect(await found({ genres: ['Mystery', 'Drama'] })).toEqual(['c']);
      expect(await found({ notGenres: ['drama'] })).toEqual(['b', 'd']);
      expect(await found({ notGenres: ['Sci-fi', 'mystery'] })).toEqual(['d']);
      expect(await found({ genres: ['mystery'], notGenres: ['DRAMA'] })).toEqual(['b']);
      expect(await found({ people: ["o'hara"] })).toEqual(['a']);
      expect(await found({ people: ['100%'] })).toEqual([]);
      // Nobody named is not them, and part of a name is somebody else.
      expect(await found({ notPeople: ["neil o'hara"] })).toEqual(['b', 'c', 'd']);
      expect(await found({ notPeople: ['MARA VOSS', 'Nobody Here'] })).toEqual(['c', 'd']);
      expect(await found({ notPeople: ['Voss', "Mara Voss\nNeil O'Hara"] })).toEqual(['a', 'b', 'c', 'd']);
      expect(await found({ people: ['Mara Voss'], notPeople: ["Neil O'Hara"] })).toEqual(['b']);
      expect(await found({ yearFrom: 2020, yearTo: 2021 })).toEqual(['a']);
      expect(await found({ maxRuntime: 7000 })).toEqual(['b']);
      expect(await found({ minRating: 8 })).toEqual(['a']);
    });
    it('replaces and removes', async () => {
      await store.upsert([stored(item('b', 'Day Ferry'), 2), stored(item('e', 'Night Train'))]);
      await store.remove(['a']);
      await store.finish();
      expect(ids(await store.lexical('night', {}, 5))).toEqual(['e']);
      expect(ids(await store.lexical('day', {}, 5))).toEqual(['b']);
      expect((await store.hashes()).get('b')).toBe('b:2');
      expect((await store.hashes()).has('a')).toBe(false);
    });

    const fill = async (fingerprint = 'm') => {
      const todo = await store.missing(fingerprint, 10);
      const at: Record<string, number[]> = { a: [1, 0, 0], b: [0, 1, 0], c: [0.6, 0.8, 0], d: [0, 0, 1] };
      await store.putVectors(fingerprint, todo.map((t) => ({ ...t, vector: at[t.id] ?? [1, 0, 0] })));
    };
    it('keeps track of what needs a vector', async () => {
      expect(await store.coverage('m')).toEqual({ done: 0, total: 4 });
      const todo = await store.missing('m', 10);
      expect(todo.at(-1)?.id).toBe('d');
      expect(await store.missing('m', 2)).toHaveLength(2);
      await fill();
      expect(await store.coverage('m')).toEqual({ done: 4, total: 4 });
      expect(await store.missing('m', 10)).toEqual([]);
      await store.upsert([stored(ITEMS[1] as IndexItem, 2)]);
      expect(ids(await store.missing('m', 10))).toEqual(['b']);
      await store.remove(['a']);
      expect(await store.coverage('m')).toEqual({ done: 2, total: 3 });
    });
    it('keeps a vector when only other details change', async () => {
      await fill();
      const b = stored(ITEMS[1] as IndexItem);
      await store.upsert([{ ...b, hash: 'other', item: { ...b.item, rating: 9 } }]);
      expect(await store.missing('m', 10)).toEqual([]);
    });
    it('ignores a vector for text that has since changed', async () => {
      await store.putVectors('m', [{ id: 'a', text: 'older text', vector: [1, 0, 0] }, { id: 'gone', text: 'x', vector: [1, 0, 0] }]);
      expect(await store.coverage('m')).toEqual({ done: 0, total: 4 });
    });
    it('finds the nearest, within a filter', async () => {
      await fill();
      const hits = await store.nearest('m', [1, 0, 0], {}, 3);
      expect(ids(hits).slice(0, 2)).toEqual(['a', 'c']);
      expect(hits[0]?.score).toBeCloseTo(1);
      expect(hits[1]?.score).toBeCloseTo(0.6);
      expect(ids(await store.nearest('m', [1, 0, 0], { types: ['Series'] }, 3))).toEqual(['c']);
      expect(ids(await store.nearest('m', [1, 0, 0], { notGenres: ['drama'] }, 3)).toSorted()).toEqual(['b', 'd']);
      expect(ids(await store.nearest('m', [1, 0, 0], { notPeople: ['Mara Voss'] }, 3)).toSorted()).toEqual(['c', 'd']);
      expect(await store.nearest('unknown', [1, 0, 0], {}, 3)).toEqual([]);
    });
    it('keeps embedders apart, whatever their size', async () => {
      await fill();
      await store.putVectors('other', [{ id: 'a', text: stored(ITEMS[0] as IndexItem).text, vector: [0, 1] }]);
      expect(await store.coverage('other')).toEqual({ done: 1, total: 4 });
      expect(ids(await store.nearest('other', [0, 1], {}, 3))).toEqual(['a']);
      const vectors = await store.vectors('m', ['Movie', 'Series']);
      expect([...vectors.keys()].toSorted()).toEqual(['a', 'b', 'c']);
      expect(vectors.get('c')?.map((x) => Math.round(x * 10))).toEqual([6, 8, 0]);
      await store.keepOnly(['other']);
      expect(await store.coverage('m')).toEqual({ done: 0, total: 4 });
      expect(await store.coverage('other')).toEqual({ done: 1, total: 4 });
    });
    it('survives being reopened', async () => {
      await fill();
      await store.setState('themes', '{"a":1}');
      await store.setState('themes', '{"a":2}');
      await store.close();
      store = await env.open();
      expect(await store.getState('themes')).toBe('{"a":2}');
      expect(await store.getState('nothing')).toBeUndefined();
      expect(ids(await store.lexical('ferry', {}, 5))).toEqual(['b']);
      expect(ids(await store.nearest('m', [0, 0, 1], {}, 1))).toEqual(['d']);
    });
    it('answers searches while it is being written to', async () => {
      const many = Array.from({ length: 200 }, (_, i) => stored(item(`x${i}`, `Extra ${i}`)));
      const writing = store.upsert(many).then(() => store.finish());
      const answers = await Promise.all(Array.from({ length: 10 }, () => store.lexical('ferry', {}, 5)));
      for (const a of answers) expect(ids(a)).toEqual(['b']);
      await writing;
      expect(await store.lexical('extra', {}, 500)).toHaveLength(200);
    });

    const [ada, ben, elsewhere] = [{ source: 's1', viewer: 'ada' }, { source: 's1', viewer: 'ben' }, { source: 's2', viewer: 'ada' }];
    const row = (id: string, value: unknown, kind = 'rating') => ({ kind, id, value });
    it('keeps what belongs to a viewer, for that viewer on that server alone', async () => {
      const { viewers } = store;
      expect(await viewers.rows(ada)).toEqual([]);
      await viewers.put(ada, [row('b', { stars: 2 }), row('a', { stars: 5, odd: ["it's", '"; --', '\u{1F680}', null] }), row('l', { items: ['z', 'a', 'z', 'm'] }, 'list')]);
      await viewers.put(ben, [row('a', { stars: 1 })]);
      await viewers.put(elsewhere, [row('a', { stars: 3 })]);
      expect(await viewers.rows(ada)).toEqual([row('l', { items: ['z', 'a', 'z', 'm'] }, 'list'), row('a', { stars: 5, odd: ["it's", '"; --', '\u{1F680}', null] }), row('b', { stars: 2 })]);
      expect(await viewers.rows(ben)).toEqual([row('a', { stars: 1 })]);
      // One title may have a row of each kind.
      const genres = row('a', { added: ["Children's"], removed: [] }, 'genres');
      await viewers.put(ada, [genres]);
      expect(await viewers.rows(ada)).toContainEqual(genres);
      expect(await viewers.rows(ada)).toHaveLength(4);
      await viewers.remove(ada, 'genres');
      await viewers.remove(ada, 'rating');
      expect(await viewers.rows(ada)).toEqual([row('l', { items: ['z', 'a', 'z', 'm'] }, 'list')]);
      expect(await viewers.rows(ben)).toEqual([row('a', { stars: 1 })]);
      expect(await viewers.rows(elsewhere)).toEqual([row('a', { stars: 3 })]);
    });
    it('lets the last write of a row win, and leaves the others alone', async () => {
      const { viewers } = store;
      await viewers.put(ada, [row('a', 1), row('b', 1)]);
      await Promise.all([viewers.put(ada, [row('a', 2)]), viewers.put(ada, [row('c', 2)]), viewers.put(ben, [row('a', 9)])]);
      await viewers.put(ada, [row('a', 3), row('a', 4)]);
      expect(await viewers.rows(ada)).toEqual([row('a', 4), row('b', 1), row('c', 2)]);
      await Promise.all(Array.from({ length: 40 }, (_, i) => viewers.put(i % 2 ? ada : ben, [row('same', i)])));
      expect((await viewers.rows(ada)).at(-1)?.value).toBe(39);
      expect((await viewers.rows(ben)).at(-1)?.value).toBe(38);
      expect(await viewers.count(ada, 'rating', [])).toBe(4);
      expect(await viewers.count(ada, 'rating', ['a', 'not there'])).toBe(3);
      expect(await viewers.count(ada, 'list', [])).toBe(0);
    });
    it('deletes all of a kind that was asked for before, and nothing asked for after', async () => {
      const { viewers } = store;
      await Promise.all([viewers.put(ada, [row('a', 1)]), viewers.remove(ada, 'rating'), viewers.put(ada, [row('b', 2)])]);
      expect(await viewers.rows(ada)).toEqual([row('b', 2)]);
      expect(await viewers.count(ada, 'rating', [])).toBe(1);
    });
    it('does not bring back what was deleted, or go over what is there, with an older copy', async () => {
      const { viewers } = store;
      await viewers.put(ada, [row('kept', 'new'), row('gone', 'new')]);
      await viewers.remove(ada, 'rating', ['gone', 'never there']);
      const old = [row('kept', 'old'), row('gone', 'old'), row('never there', 'old'), row('gone', 'old', 'list')];
      await viewers.add(ada, old);
      await viewers.add(ada, old);
      expect(await viewers.rows(ada)).toEqual([row('gone', 'old', 'list'), row('kept', 'new'), row('never there', 'old')]);
      // Doing it again on purpose is something else.
      await viewers.put(ada, [row('gone', 'again')]);
      expect(await viewers.rows(ada)).toContainEqual(row('gone', 'again'));
    });
    it('keeps channels: one\'s own to oneself, and those for everyone for all on that server', async () => {
      const { viewers } = store;
      const channel = (id: string, viewer: string, more: Partial<ChannelRow> = {}): ChannelRow => ({ id, viewer, shared: false, deleted: false, value: { title: id }, ...more });
      const [mine, all] = [channel('mine', 'ada'), channel('open', 'ada', { shared: true })];
      expect(await viewers.putChannel('s1', mine)).toBe(true);
      expect(await viewers.putChannel('s1', all)).toBe(true);
      expect(await viewers.channels(ada)).toEqual([mine, all]);
      expect(await viewers.channels(ben)).toEqual([all]);
      expect(await viewers.channels(elsewhere)).toEqual([]);
      expect(await viewers.channel('s2', 'open')).toBeUndefined();
      // Whoever made it stays its maker.
      expect(await viewers.putChannel('s1', { ...all, viewer: 'ben', value: 'taken' })).toBe(false);
      expect(await viewers.channel('s1', 'open')).toEqual(all);
      const gone = { ...all, deleted: true };
      expect(await viewers.putChannel('s1', gone)).toBe(true);
      expect(await viewers.channels(ben)).toEqual([]);
      expect(await viewers.channel('s1', 'open')).toEqual(gone);
      await viewers.addChannel('s1', all);
      await viewers.addChannel('s1', { ...mine, value: 'old' });
      await viewers.addChannel('s1', channel('more', 'ada'));
      expect(await viewers.channels(ada)).toEqual([mine, channel('more', 'ada')]);
    });
    it('keeps the index and what belongs to viewers apart, also when reopened', async () => {
      await store.viewers.put(ada, [row('a', { stars: 5 }), row('b', { stars: 1 })]);
      await store.viewers.remove(ada, 'rating', ['b']);
      await store.remove(['a', 'b', 'c', 'd']);
      await store.keepOnly([]);
      await store.close();
      store = await env.open();
      expect(await store.viewers.rows(ada)).toEqual([row('a', { stars: 5 })]);
      await store.viewers.add(ada, [row('b', { stars: 1 })]);
      expect(await store.viewers.rows(ada)).toHaveLength(1);
    });
    it('adds the tables of viewers to a database from before them, and keeps its index', async () => {
      await fill();
      await store.setState('themes', 'x');
      await store.close();
      await env.before();
      store = await env.open();
      expect((await store.all()).toSorted((x, y) => x.id.localeCompare(y.id))).toEqual(ITEMS);
      expect(ids(await store.lexical('ferry', {}, 5))).toEqual(['b']);
      expect(await store.coverage('m')).toEqual({ done: 4, total: 4 });
      expect(await store.getState('themes')).toBe('x');
      await store.viewers.put(ada, [row('a', 1)]);
      expect(await store.viewers.rows(ada)).toEqual([row('a', 1)]);
    });
  });
}
