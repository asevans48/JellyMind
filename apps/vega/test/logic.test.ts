import type { Card, HomeParts, Library } from '@jellymind/app-logic';
import { JellyfinError } from '@jellymind/jellyfin';
import { describe, expect, it, vi } from 'vitest';
import { addressesOf } from '../src/logic/address.ts';
import { Keep, type DeviceStorage } from '../src/logic/keep.ts';
import { explain, Friendly } from '../src/logic/problems.ts';
import { about, caption, lineOf, pageOf, playLabel, showOf } from '../src/logic/title.ts';
import { alsoIn, whereTo, type Stood } from '../src/logic/places.ts';
import { along, homeOf, mineOf, wholeOf, type TitleRow } from '../src/logic/viewer.ts';

const card = (id: string, more: Partial<Card> = {}): Card => ({ id, type: 'Movie', title: id, genres: [], overview: '', favourite: false, played: false, position: 0, ...more });
const episode = (season: number, number: number, more: Partial<Card> = {}) =>
  card(`s${season}e${number}`, { type: 'Episode', season, episode: number, seriesId: 'show', seriesTitle: 'The Show', duration: 1800, ...more });

describe('an address', () => {
  it('is tried at the usual port first when it names none', () => {
    expect(addressesOf(' Media-Box ')).toEqual(['http://media-box:8765', 'http://media-box']);
    expect(addressesOf('192.168.1.20')).toEqual(['http://192.168.1.20:8765', 'http://192.168.1.20']);
  });
  it('is taken as it is with a port or the kind of address', () => {
    expect(addressesOf('media-box:9000')).toEqual(['http://media-box:9000']);
    expect(addressesOf('media-box:80')).toEqual(['http://media-box']);
    expect(addressesOf('https://tv.example.invalid/mind/')).toEqual(['https://tv.example.invalid/mind']);
  });
  it('is refused in words when it is none, or holds a sign-in', () => {
    for (const text of ['', 'a b:c', 'ftp://box', 'http://me:secret@box']) expect(() => addressesOf(text), text).toThrow(Friendly);
    expect(() => addressesOf('http://me:secret@box')).not.toThrow(/secret/);
  });
});

describe('what this device keeps', () => {
  const storage = (kept = new Map<string, string>()): DeviceStorage & { kept: Map<string, string> } => ({
    kept, getItem: async (k) => kept.get(k) ?? null, setItem: async (k, v) => void kept.set(k, v), removeItem: async (k) => void kept.delete(k),
  });
  it('is there at the next start, until it is forgotten', async () => {
    const disk = storage();
    const keep = new Keep(disk);
    const thing = await keep.open<{ n: number }>('thing');
    expect(thing.read()).toBeUndefined();
    thing.write({ n: 1 });
    thing.write({ n: 2 });
    expect(thing.read()).toEqual({ n: 2 });
    await keep.settled();
    expect((await new Keep(disk).open('thing')).read()).toEqual({ n: 2 });
    thing.forget();
    await keep.settled();
    expect(disk.kept.size).toBe(0);
  });
  it('is nothing when it is damaged, and a write that fails stops nothing and says nothing of what it was', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const keep = new Keep({ ...storage(new Map([['thing', '{']])), setItem: () => Promise.reject(new Error('full: my-token')) });
    const thing = await keep.open<string>('thing');
    expect(thing.read()).toBeUndefined();
    thing.write('my-token');
    await keep.settled();
    expect(thing.read()).toBe('my-token');
    expect(JSON.stringify(said.mock.calls)).not.toContain('my-token');
    said.mockRestore();
  });
});

describe('what went wrong', () => {
  it('is said in words, and never what a program would say', () => {
    expect(explain(new Friendly('Like this'))).toBe('Like this');
    expect(explain(new JellyfinError({}))).toBe('Jellyfin could not be reached');
    expect(explain(new JellyfinError({ status: 401 }))).toBe('Jellyfin did not accept that');
    expect(explain(new JellyfinError({ status: 500 }))).toBe('Jellyfin answered with an error (500)');
    expect(explain(new TypeError('undefined is not a function'))).toBe('Something went wrong. Try again');
    expect(explain(undefined)).toBe('Something went wrong. Try again');
  });
});

describe('a title', () => {
  it('has a line with what is known of it', () => {
    expect(lineOf(card('a', { year: 2018, duration: 7260, certificate: 'PG', rating: 7.7 }))).toBe('2018 · 2h 01m · PG · ★ 7.7');
    expect(lineOf(card('a'))).toBe('');
    const show = card('show', { type: 'Series', year: 2022 });
    expect(lineOf(show, { card: show, episodes: [episode(0, 1), episode(1, 1), episode(2, 1)], people: [], quality: '' } as never)).toBe('2022 · 2 seasons');
  });
  it('says what is left of it, and an episode names its show', () => {
    expect(about(card('a', { duration: 7200, position: 3600 })).line).toBe('1h 00m left');
    expect(about(episode(1, 2))).toEqual({ title: 'The Show', line: 'S1 E2 · s1e2 · 30 min' });
    expect(caption(episode(1, 2), 0)).toBe('S1 E2 · Next up');
    expect(pageOf(episode(1, 2))).toBe('show');
    expect(pageOf(card('a'))).toBe('a');
  });
  it('has a button that says what will play', () => {
    expect(playLabel(card('a'))).toBe('Play');
    expect(playLabel(card('a', { position: 9 }))).toBe('Resume');
    expect(playLabel(card('show', { type: 'Series' }), episode(1, 2, { position: 9 }))).toBe('Resume S1 E2');
    expect(playLabel(card('show', { type: 'Series' }))).toBe('Play');
  });
  it('that is a show opens at the season that is next', () => {
    const all = [episode(0, 1), episode(1, 1, { played: true }), episode(1, 2, { played: true }), episode(2, 1), episode(2, 2)];
    const show = showOf(all.slice(1));
    expect(show.seasons.map((s) => [s.name, s.watched, s.episodes.length])).toEqual([['Season 1', 2, 2], ['Season 2', 0, 2]]);
    expect(show).toMatchObject({ at: 1, next: { id: 's2e1' } });
    expect(showOf(all, all[4]).next?.id).toBe('s2e2');
    expect(showOf(all).seasons[0]?.name).toBe('Specials');
    expect(showOf([])).toEqual({ seasons: [], next: undefined, at: 0 });
  });
});

describe('Home', () => {
  const list = (id: string, kind: 'playlist' | 'collection', items: string[]) => ({ id, kind, title: id, smart: false, items, art: [] });
  const titles = Array.from({ length: 12 }, (_, i) => card(`film${i}`, { genres: ['Drama'], rating: 8, wide: 'w', overview: 'o', added: `2025-01-${10 + i}` }));
  const library = (more: Partial<Library> = {}): Library => ({ titles, finish: [], next: [], later: [], lists: [], ...more }) as Library;
  it('has the rows of the desktop, with the viewer\'s lists among them and no empty ones', () => {
    const lists = [list('Mine', 'playlist', ['film1']), list('Empty', 'playlist', []), list('Set', 'collection', ['film2'])];
    const { rows, hero } = homeOf(library({ lists, finish: [card('half', { position: 9, duration: 100, lastPlayed: new Date().toISOString() })], next: [episode(1, 2)] }), Date.now());
    expect(rows[0]).toMatchObject({ id: 'finish' });
    expect(rows[1]).toMatchObject({ id: 'next' });
    expect(rows.find((r) => r.id === 'playlists')).toMatchObject({ lists: [{ id: 'Mine' }] });
    expect(rows.find((r) => r.id === 'collections')).toMatchObject({ lists: [{ id: 'Set' }] });
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(hero?.id).toMatch(/^film/);
  });
  it('gives the reason that comes with what the server recommends', () => {
    const parts: HomeParts = { picks: titles.slice(0, 6).map((t) => ({ id: t.id })), because: [], themes: [], fit: {} } as never;
    expect(homeOf(library(), Date.now(), parts).rows.find((r) => r.id === 'picks')).toMatchObject({ title: 'Top picks for you', reason: 'Based on what you watch and save', ai: true });
    expect(homeOf(library(), Date.now(), parts).heroWhy).toBe('Top pick for you');
    expect(homeOf(library({ titles: [] }), Date.now())).toMatchObject({ rows: [], hero: undefined });
  });
});

describe('where the focus goes when the rows were read again', () => {
  const first = { id: 'e1', seriesId: 'show' };
  const stood: Stood = { row: 'next', at: 0, card: first, place: 0, also: [] };
  const other = { id: 'x1', seriesId: 'other' };
  it('is the same card, wherever it is by now', () => {
    expect(whereTo([{ id: 'next', items: [other, first] }], stood)).toEqual({ row: 'next', card: 'e1' });
    expect(whereTo([{ id: 'next', items: [other] }, { id: 'later', items: [first] }], stood)).toEqual({ row: 'later', card: 'e1' });
  });
  it('is the next episode of the show once this one is finished, and not the card beside it', () => {
    expect(whereTo([{ id: 'next', items: [other, { id: 'e2', seriesId: 'show' }] }], stood)).toEqual({ row: 'next', card: 'e2' });
    expect(whereTo([{ id: 'next', items: [other] }, { id: 'again', items: [{ id: 'show' }] }], stood)).toEqual({ row: 'again', card: 'show' });
  });
  it('stays in a row that it was taken off, though another has it as before', () => {
    const rows = [{ id: 'mine', items: [first, other] }, { id: 'queue', items: [first, other] }];
    expect(alsoIn(rows, 'queue', first)).toEqual(['mine']);
    const queued: Stood = { ...stood, row: 'queue', at: 1, also: ['mine'] };
    expect(whereTo([{ id: 'mine', items: [first, other] }, { id: 'queue', items: [other] }], queued)).toEqual({ row: 'queue', card: 'x1' });
  });
  it('is what stands in its place when it is gone, or else the nearest row', () => {
    const film: Stood = { row: 'finish', at: 1, card: { id: 'film' }, place: 3, also: [] };
    expect(whereTo([{ id: 'next', items: [other] }, { id: 'finish', items: [{ id: 'a' }, { id: 'b' }] }], film)).toEqual({ row: 'finish', card: 'b' });
    expect(whereTo([{ id: 'next', items: [other] }, { id: 'new', items: [{ id: 'a' }, { id: 'b' }] }, { id: 'mine', items: [] }], film)).toEqual({ row: 'new', card: 'a' });
    expect(whereTo([{ id: 'mine', items: [] }], film)).toBeUndefined();
  });
});

describe('My list', () => {
  const nothing: Library = { titles: [card('a')], finish: [], next: [], lists: [], later: [], playlistsAvailable: true, kept: 'server' };
  const list = (kind: 'playlist' | 'collection', items: string[]) => ({ id: `${kind}${items.length}`, kind, title: kind, smart: false, items, art: [] });
  it('says how to fill it while it is empty', () => {
    const rows = mineOf(nothing);
    expect(rows.map((r) => r.id)).toEqual(['mine', 'queue', 'playlists']);
    for (const r of rows) expect(r).toHaveProperty('empty');
  });
  it('has what was saved, the queue in its order with what plays next, and the lists that hold something', () => {
    const show = card('show', { type: 'Series', title: 'The Show' });
    const rows = mineOf({
      ...nothing, titles: [card('a', { favourite: true, played: true }), card('b', { favourite: true }), card('c'), card('d', { favourite: true, hidden: true })],
      later: [{ card: show, next: episode(1, 2), ids: ['s1e2', 's1e3'] }, { card: card('a', { year: 1999 }), ids: ['a'] }],
      lists: [list('playlist', ['a']), list('playlist', []), list('collection', ['a', 'b'])],
    });
    expect(rows).toMatchObject([
      { id: 'mine', reason: '3 saved, 2 not watched yet', cards: [{ id: 'a' }, { id: 'b' }, { id: 'd' }] },
      { id: 'queue', opens: true, cards: [{ id: 'show' }, { id: 'a' }], lines: { show: 'Next: S1 E2 · s1e2 · 2 episodes left', a: '1999' } },
      { id: 'playlists', lists: [{ id: 'playlist1' }] }, { id: 'collections', lists: [{ id: 'collection2' }] },
    ]);
  });
});

describe('See all', () => {
  const many = Array.from({ length: 20 }, (_, i) => card(`t${i}`, { genres: ['Drama'], rating: i / 2, played: i === 19 }));
  const row: TitleRow = { id: 'genre:Drama', title: 'Drama', shape: 'poster', cards: many.slice(0, 15) };
  it('is there when a row has more than fits, and the row is cut', () => {
    expect(along(row)).toMatchObject({ all: 15, cards: { length: 12 } });
    expect(along({ ...row, cards: many.slice(0, 4) })).not.toHaveProperty('all');
    expect(along({ ...row, cards: many.slice(0, 4) }, 20)).toMatchObject({ all: 20, cards: { length: 4 } });
  });
  it('shows all of a genre or a theme, and of others what the row has', () => {
    const library = { titles: many } as Library;
    expect(wholeOf(library, [row], 'genre:Drama')?.cards.map((c) => c.id).slice(0, 2)).toEqual(['t19', 't18']);
    const parts: HomeParts = { picks: [], because: [], fit: {}, themes: [{ id: 'x', name: 'At sea', items: ['t3', 't4', 'gone'] }] };
    expect(wholeOf(library, [], 'theme:x', parts)).toMatchObject({ title: 'At sea', cards: [{ id: 't3' }, { id: 't4' }] });
    expect(wholeOf(library, [{ ...row, id: 'gems' }], 'gems')?.cards).toHaveLength(15);
    expect(wholeOf(library, [row], 'gone')).toBeUndefined();
  });
});
