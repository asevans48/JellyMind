import { describe, expect, it } from 'vitest';
import {
  cleanGenres, clock, CueReader, filterCards, finishRow, homeRows, runtime, search, settle, withOverlay,
  type Card, type Library,
} from '../src/index.ts';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, type: 'Movie', title: id, genres: [], overview: '', favourite: false, played: false, position: 0, ...over,
});
const ids = (cards: Card[]) => cards.map((c) => c.id);
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

it('gives each genre one spelling and splits joined ones', () => {
  expect(cleanGenres(['Science Fiction', 'Sci-Fi & Fantasy', 'Drama'])).toEqual(['Sci-fi', 'Fantasy', 'Drama']);
});

describe('filters', () => {
  const cards = [
    card('a', { genres: ['Sci-fi', 'Comedy'], year: 1994, duration: 90 * 60, rating: 8 }),
    card('b', { genres: ['Sci-fi'], year: 2004, played: true }),
    card('c', { genres: ['Comedy'] }),
  ];
  it('combines genres', () => expect(ids(filterCards(cards, { genres: ['Sci-fi', 'Comedy'] }))).toEqual(['a']));
  it('leaves out titles with no year or runtime when filtering by them', () => {
    expect(ids(filterCards(cards, { decade: 1990 }))).toEqual(['a']);
    expect(ids(filterCards(cards, { maxMinutes: 100 }))).toEqual(['a']);
  });
  it('hides watched titles', () => expect(ids(filterCards(cards, { unwatched: true }))).toEqual(['a', 'c']));
  it('sorts titles without their article', () => {
    const list = [card('1', { title: 'The Zoo' }), card('2', { title: 'Apple' }), card('3', { title: 'A Bee' })];
    expect(ids(filterCards(list, { sort: 'title' }))).toEqual(['2', '3', '1']);
  });
});

describe('search', () => {
  const cards = [
    card('plot', { title: 'Other', overview: 'A ferry sinks' }),
    card('title', { title: 'Night Ferry' }),
    card('genre', { title: 'Nope', genres: ['Comedy'] }),
    card('accent', { title: 'Amélie' }),
  ];
  it('puts titles before plots', () => expect(ids(search(cards, 'ferry'))).toEqual(['title', 'plot']));
  it('needs every word', () => expect(ids(search(cards, 'night comedy'))).toEqual([]));
  it('ignores accents', () => expect(ids(search(cards, 'amelie'))).toEqual(['accent']));
  it('returns nothing for an empty prompt', () => expect(search(cards, '  ')).toEqual([]));
});

describe('home', () => {
  it('orders Finish watching by recency, with stale titles last and very old ones gone', () => {
    const cards = [card('old', { lastPlayed: daysAgo(100) }), card('stale', { lastPlayed: daysAgo(40) }), card('new', { lastPlayed: daysAgo(1) })];
    expect(ids(finishRow(cards, NOW))).toEqual(['new', 'stale']);
  });
  it('shows personal rows with one title, hides thin ones, and repeats a title at most twice', () => {
    const titles = Array.from({ length: 6 }, (_, i) => card(`m${i}`, { genres: ['Drama'], rating: 8, duration: 80 * 60, favourite: i === 0 }));
    const library: Library = { titles, finish: [], next: [], lists: [], playlistsAvailable: true };
    const { rows } = homeRows(library, NOW);
    expect(rows.map((r) => r.id)).toContain('saved');
    expect(rows.map((r) => r.id)).not.toContain('new-shows');
    for (const t of titles) {
      expect(rows.filter((r) => r.id !== 'saved' && r.cards.some((c) => c.id === t.id)).length).toBeLessThanOrEqual(2);
    }
  });
  it('copes with an empty library', () =>
    expect(homeRows({ titles: [], finish: [], next: [], lists: [], playlistsAvailable: true }, NOW)).toEqual({ hero: undefined, rows: [] }));
});

describe('watched state on this device', () => {
  const server = { position: 500, played: false, favourite: true, lastPlayed: daysAgo(3) };
  it('leaves the server state alone where nothing was changed', () => {
    expect(withOverlay(server, undefined)).toBe(server);
    expect(withOverlay(server, { favourite: false, at: daysAgo(0) })).toEqual({ ...server, favourite: false });
  });
  it('clears the position when marked watched', () =>
    expect(withOverlay(server, { played: true, at: daysAgo(0) })).toMatchObject({ position: 0, played: true }));
  it.each([
    [100, { position: 0 }], [3000, { position: 3000 }], [5700, { position: 0, played: true }],
  ])('settles %d of 6000 seconds', (at, want) => expect(settle(at, 6000)).toEqual(want));
});

describe('subtitles', () => {
  const VTT = 'WEBVTT\n\n00:01.000 --> 00:02.500\n<i>Hello</i>\nthere\n\n1:00:00.000 --> 1:00:01.000\nA &lt;b&gt;\n\n';
  const want = [{ start: 1, end: 2.5, text: 'Hello\nthere' }, { start: 3600, end: 3601, text: 'A <b>' }];
  it.each([1, 7, 1000])('reads cues in pieces of %d', (size) => {
    const reader = new CueReader();
    const out = [];
    for (let i = 0; i < VTT.length; i += size) out.push(...reader.push(VTT.slice(i, i + size)));
    expect([...out, ...reader.end()]).toEqual(want);
  });
});

it('formats times', () => {
  expect([runtime(8040), runtime(2520), runtime(undefined)]).toEqual(['2h 14m', '42 min', '']);
  expect([clock(1304), clock(3725)]).toEqual(['21:44', '1:02:05']);
});
