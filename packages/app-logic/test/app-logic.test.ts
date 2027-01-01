import { EMPTY_PLAN, type QueryPlan } from '@jellymind/contracts';
import { describe, expect, it } from 'vitest';
import {
  addedBy, chipsOf, cleanGenres, clock, genresInTags, genresOf, withGenre, CueReader, differs, facetsOf, filterCards, finishRow, historyOf, homeRows, letterOf, Listening, queueFrom, readControl, runtime, search, settle, tasteOf, withOverlay,
  type Card, type Library,
} from '../src/index.ts';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, type: 'Movie', title: id, genres: [], overview: '', favourite: false, played: false, position: 0, ...over,
});
const ids = (cards: Card[]) => cards.map((c) => c.id);
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

it('reads genres from tags, but only where the tag says so', () => {
  expect(genresInTags(['Space Western', 'desert'], ['Adventure'])).toEqual(['Sci-fi', 'Western']);
  expect(genresInTags(['dark comedy', 'musical'], ['Comedy'])).toEqual(['Music']);
  expect(genresInTags(['nuclear war', 'cold war', 'live action and animation', 'alternate history', 'family conflict', 'haunted house', 'star wars'])).toEqual([]);
});
it('lets what the viewer did about a genre win over everybody else', () => {
  const [listed, found] = [['Sci-fi', 'Adventure'], ['Western', 'Drama']];
  expect(genresOf(listed, found)).toEqual({ genres: ['Sci-fi', 'Adventure', 'Western', 'Drama'], matched: ['Western', 'Drama'] });
  const change = { added: ['Comedy', 'Drama'], removed: ['Adventure', 'Western'] };
  const now = genresOf(listed, found, change);
  expect(now).toEqual({ genres: ['Sci-fi', 'Comedy', 'Drama'], byHand: change });
  expect(['Sci-fi', 'Comedy', 'Drama'].map((g) => addedBy(now, g))).toEqual([undefined, 'viewer', 'viewer']);
  // Found or listed later on, it still is what the viewer made of it.
  expect(genresOf([...listed, 'Western'], ['Adventure', 'Comedy'], change)).toEqual(now);
});
it('keeps only what differs, for each genre the last thing that was done', () => {
  const added = withGenre(undefined, 'Comedy', true, false);
  expect(added).toEqual({ added: ['Comedy'], removed: [] });
  expect(withGenre(added, 'Comedy', true, true)).toEqual(added);
  // Taken away is remembered, also of one that was the viewer's own: a tag may name it tomorrow.
  const gone = withGenre(added, 'Comedy', false, false);
  expect(gone).toEqual({ added: [], removed: ['Comedy'] });
  expect(withGenre(gone, 'Comedy', true, false)).toEqual(added);
  expect(withGenre({ added: [], removed: ['Drama'] }, 'Drama', true, true)).toBeUndefined();
});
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
    expect(ids(filterCards(cards, { decades: [1990] }))).toEqual(['a']);
    expect(ids(filterCards(cards, { runtimes: [90] }))).toEqual(['a']);
  });
  it('takes any of the genres when told to, and counts each on its own then', () => {
    expect(ids(filterCards(cards, { genres: ['Sci-fi', 'Comedy'], anyGenre: true }))).toEqual(['a', 'b', 'c']);
    expect(ids(filterCards(cards, { genres: [], anyGenre: true }))).toEqual(['a', 'b', 'c']);
    expect(facetsOf(cards, { genres: ['Sci-fi'] }).genres).toEqual([{ value: 'Comedy', count: 1 }, { value: 'Sci-fi', count: 2 }]);
    expect(facetsOf(cards, { genres: ['Sci-fi'], anyGenre: true }).genres).toEqual([{ value: 'Comedy', count: 2 }, { value: 'Sci-fi', count: 2 }]);
  });
  it('hides watched titles', () => expect(ids(filterCards(cards, { watched: false }))).toEqual(['a', 'c']));
  it('sorts titles without their article', () => {
    const list = [card('1', { title: 'The Zoo' }), card('2', { title: 'Apple' }), card('3', { title: 'A Bee' })];
    expect(ids(filterCards(list, { sort: 'title' }))).toEqual(['2', '3', '1']);
    expect(ids(filterCards(list, { sort: 'title', descending: true }))).toEqual(['1', '3', '2']);
  });
  it('sorts both ways, with what is not known last either way', () => {
    const list = [card('none'), card('low', { rating: 4, duration: 60 }), card('high', { rating: 9, duration: 90 }), card('also', { rating: 4, duration: 30 })];
    expect(ids(filterCards(list, { sort: 'rating' }))).toEqual(['high', 'also', 'low', 'none']);
    expect(ids(filterCards(list, { sort: 'rating', descending: false }))).toEqual(['also', 'low', 'high', 'none']);
    expect(ids(filterCards(list, { sort: 'runtime' }))).toEqual(['also', 'low', 'high', 'none']);
    expect(ids(filterCards(list, { sort: 'runtime', descending: true }))).toEqual(['high', 'low', 'also', 'none']);
  });
  it('puts a rating in the range that ends with it', () => {
    const rated = (r: number | null) => ids(filterCards([0.4, 1, 1.1, 2, 7, 7.1, 8, 10].map((n) => card(String(n), { rating: n })).concat(card('none')), { ratings: [r] }));
    expect(rated(1)).toEqual(['0.4', '1']);
    expect(rated(2)).toEqual(['1.1', '2']);
    expect(rated(8)).toEqual(['7.1', '8']);
    expect(rated(10)).toEqual(['10']);
    expect(rated(null)).toEqual(['none']);
  });
  it('files titles under a letter, and the rest together', () => {
    expect(['The Matrix', 'Éclair', '12 Monkeys', 'A Bee', '…And Justice'].map((title) => letterOf(card('x', { title })))).toEqual(['M', 'E', '#', 'B', '#']);
  });
  it('takes any of several values, and counts what each would show beside the other filters', () => {
    const f = { decades: [1990, null], watched: false };
    expect(ids(filterCards(cards, f))).toEqual(['a', 'c']);
    const facets = facetsOf(cards, f);
    expect(facets.decades).toEqual([{ value: 2000, count: 0 }, { value: 1990, count: 1 }, { value: null, count: 1 }]);
    expect(facets.genres).toEqual([{ value: 'Comedy', count: 2 }, { value: 'Sci-fi', count: 1 }]);
    expect(facets.watched).toEqual([{ value: false, count: 2 }, { value: true, count: 0 }]);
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
    const library: Library = { titles, finish: [], next: [], lists: [], later: [], playlistsAvailable: true, kept: 'device' as const };
    const { rows } = homeRows(library, NOW);
    expect(rows.map((r) => r.id)).toContain('saved');
    expect(rows.map((r) => r.id)).not.toContain('new-shows');
    for (const t of titles) {
      expect(rows.filter((r) => r.id !== 'saved' && r.cards.some((c) => c.id === t.id)).length).toBeLessThanOrEqual(2);
    }
  });
  it('copes with an empty library', () =>
    expect(homeRows({ titles: [], finish: [], next: [], lists: [], later: [], playlistsAvailable: true, kept: 'device' as const }, NOW)).toMatchObject({ hero: undefined, rows: [] }));
});

describe('home with recommendations', () => {
  const titles = Array.from({ length: 90 }, (_, i) => card(`m${i}`, {
    genres: [i % 2 ? 'Drama' : 'Comedy'], rating: 6 + (i % 4), wide: 'w', overview: 'o', duration: 100 * 60,
    ...(i < 3 ? { played: true, lastPlayed: daysAgo(i + 1) } : {}), ...(i === 5 ? { hidden: true } : {}), ...(i === 6 ? { favourite: true } : {}),
  }));
  const library: Library = {
    titles, finish: [], next: [], later: [], playlistsAvailable: true, kept: 'device' as const,
    lists: [{ id: 'c', kind: 'collection', title: 'Set', smart: false, items: ['m0', 'm7'], art: [] }],
  };
  const all = (from: number, n: number) => Array.from({ length: n }, (_, i) => `m${from + i}`);
  const parts = {
    picks: all(5, 12).map((id) => ({ id, because: 'm1' })), because: [{ seed: 'm0', items: all(20, 8) }, { seed: 'm6', items: all(28, 8) }],
    themes: [{ id: 't', name: 'Lost at sea', items: all(10, 10) }], fit: Object.fromEntries(titles.map((t, i) => [t.id, i / 90])),
  };
  const { hero, heroWhy, rows } = homeRows(library, NOW, parts);
  it('says why for everything it chose', () => {
    expect(hero?.id).toMatch(/^m\d+$/);
    expect(heroWhy).toBe('Top pick for you, because you watched m1');
    expect(rows.map((r) => r.title)).toEqual(expect.arrayContaining(['Top picks for you', 'Because you watched m0', 'Because you saved m6', 'Lost at sea', 'Next in Set', 'Hidden gems']));
    for (const r of rows.filter((x) => x.ai && !x.id.startsWith('because:'))) expect(r.reason).toBeTruthy();
  });
  it('never shows a title marked Not interested', () => expect(rows.flatMap((r) => ids(r.cards))).not.toContain('m5'));
  it('names what the viewer did with the title a pick is like, and never the pick itself', () => {
    const why = (because: (id: string) => string) => homeRows(library, NOW, { ...parts, picks: parts.picks.map((p) => ({ id: p.id, because: because(p.id) })) }).heroWhy;
    expect(why(() => 'm6')).toBe('Top pick for you, because you saved m6');
    // In a playlist of the viewer's: liked, and neither watched nor saved.
    expect(why(() => 'm40')).toBe('Top pick for you, because m40 is in your playlists');
    expect(why((id) => id)).toBe('Top pick for you');
  });
  it('keeps rows of one kind apart and mostly different from their neighbours', () => {
    const kind = (id: string) => id.split(':')[0];
    rows.slice(1).forEach((r, i) => {
      const above = rows[i];
      if (r.id.includes(':')) expect(kind(r.id)).not.toBe(kind(above?.id ?? ''));
      if (r.id === 'saved' || above?.id === 'saved') return;
      const shown = new Set(ids(above?.cards.slice(0, 10) ?? []));
      expect(r.cards.slice(0, 10).filter((c) => shown.has(c.id)).length).toBeLessThanOrEqual(3);
    });
  });
});

describe('taste', () => {
  const titles = [
    card('new', { played: true, lastPlayed: daysAgo(1) }), card('old', { played: true, lastPlayed: daysAgo(180) }), card('love', { favourite: true }),
    card('no', { hidden: true, played: true }), card('left', { position: 300, duration: 6000, lastPlayed: daysAgo(60) }),
    card('show', { type: 'Series' }), card('listed'), card('ruled'),
  ];
  const t = tasteOf({
    titles, finish: [], next: [card('e', { type: 'Episode', seriesId: 'show' })],
    lists: [{ id: 'p', kind: 'playlist', title: '', smart: false, items: ['listed'], art: [] }, { id: 's', kind: 'playlist', title: '', smart: true, items: ['ruled'], art: [] }],
  }, NOW);
  const weight = (id: string) => t.liked.find((l) => l.id === id)?.weight ?? 0;
  it('weighs favourites most, then recent titles', () => {
    expect(weight('love')).toBeGreaterThan(weight('new'));
    expect(weight('new')).toBeGreaterThan(weight('old'));
    expect(weight('show')).toBeGreaterThan(0);
    expect(weight('listed')).toBeGreaterThan(0);
    expect(weight('ruled')).toBe(0);
  });
  it('turns away from what was turned down or given up on', () => expect(t.disliked).toEqual([{ id: 'no', weight: 1 }, { id: 'left', weight: 0.3 }]));
  it('does not offer what was seen, but still offers what was saved', () => expect(t.exclude.toSorted()).toEqual(['left', 'new', 'no', 'old', 'show']));
  it('starts rows from what was watched lately and what was saved', () => expect(t.seeds).toEqual(['new', 'love', 'old']));
});

describe('Watch later', () => {
  const later = [{ card: card('m'), ids: ['m'] }, { card: card('show', { type: 'Series' }), next: card('e2', { type: 'Episode' }), ids: ['e2', 'e3'] }, { card: card('e3', { type: 'Episode' }), ids: ['e3'] }];
  it('plays each title once, a show as its episodes', () => {
    expect(queueFrom(later)).toEqual({ id: 'm', queue: ['e2', 'e3'] });
    expect(queueFrom(later, 'e2')).toEqual({ id: 'e2', queue: ['e3'] });
    expect(queueFrom([])).toBeUndefined();
  });
  it('is a row on the home page, with the next episode of a show', () => {
    const { rows } = homeRows({ titles: [card('m')], finish: [], next: [], lists: [], later, playlistsAvailable: true, kept: 'device' as const }, NOW);
    expect(ids(rows.find((r) => r.id === 'later')?.cards ?? [])).toEqual(['m', 'e2', 'e3']);
  });
});

describe('history', () => {
  const library = {
    titles: [
      card('old', { played: true, lastPlayed: daysAgo(200), added: daysAgo(300) }), card('new', { played: true, lastPlayed: daysAgo(2), added: daysAgo(5) }),
      card('begun', { position: 60, lastPlayed: daysAgo(1), added: daysAgo(300) }), card('undated', { played: true }), card('unseen', { added: daysAgo(1) }),
      card('show', { type: 'Series' }),
    ],
    finish: [], next: [card('e2', { type: 'Episode', seriesId: 'show', lastPlayed: daysAgo(0) })],
  };
  it('is what was watched or started, the latest first', () => expect(ids(historyOf(library, {}, NOW))).toEqual(['show', 'begun', 'new', 'old', 'undated']));
  it('narrows to what was watched or added lately', () => {
    expect(ids(historyOf(library, { watchedWithin: 7 }, NOW))).toEqual(['show', 'begun', 'new']);
    expect(ids(historyOf(library, { addedWithin: 30 }, NOW))).toEqual(['new']);
    expect(ids(historyOf(library, { type: 'Movie', watchedWithin: 1 }, NOW))).toEqual(['begun']);
  });
});

describe('watched state on this device', () => {
  it('has no date once marked as not watched', () => {
    expect(withOverlay({ position: 0, played: true, favourite: true, lastPlayed: daysAgo(1) }, { played: false, position: 0, at: daysAgo(0) })).toEqual({ position: 0, played: false, favourite: true });
  });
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

describe('commands to the player', () => {
  it.each([
    ['Pause', { do: 'pause' }], ['keep going', { do: 'play' }], ['play from the beginning', { do: 'restart' }],
    ['next episode', { do: 'next' }], ['Skip the intro.', { do: 'skip' }], ['mute', { do: 'mute' }],
    ['go back 30 seconds', { do: 'move', by: -30 }], ['forward two minutes', { do: 'move', by: 120 }], ['back', { do: 'move', by: -10 }],
    ['rewind', { do: 'move', by: -10 }], ['please turn on the subtitles', { do: 'subtitles', on: true }], ['no captions', { do: 'subtitles', on: false }],
    ['French subtitles', { do: 'subtitles', on: true, language: 'french' }], ['switch to English audio', { do: 'audio', language: 'english' }],
  ])('reads "%s"', (text, want) => expect(readControl(text)).toEqual(want));
  it.each(['play night ferry', 'back to the harbour', 'back some minutes', 'the pause', ''])('leaves "%s" alone', (text) => expect(readControl(text)).toBeUndefined());
});

describe('what the app understood', () => {
  const plan = (filters: Partial<QueryPlan['filters']>, over: Partial<QueryPlan> = {}): QueryPlan => ({ ...EMPTY_PLAN, ...over, filters: { ...EMPTY_PLAN.filters, ...filters } });
  const labels = (p: QueryPlan) => chipsOf(p).map((c) => c.label);
  it('names each part', () => {
    expect(labels(plan({ types: ['Movie'], genres: ['Comedy'], people: ['Mara Voss'], yearFrom: 1990, yearTo: 1999, maxRuntimeMinutes: 120, unwatchedOnly: true }, { semanticQuery: 'a heist', sort: 'rating' })))
      .toEqual(['Movies', 'Comedy', 'With Mara Voss', '1990s', 'Under 2 hours', 'Unwatched', 'Best rated first', '“a heist”']);
    expect(labels(plan({}, { intent: 'similar_to', referenceTitle: 'Low Tide' }))).toEqual(['Like Low Tide']);
  });
  it.each([[null, 1979, 'Before 1980'], [2010, null, '2010 or later'], [2004, 2004, '2004'], [1996, 1999, '1996–1999']])('years %s to %s', (yearFrom, yearTo, want) =>
    expect(labels(plan({ yearFrom, yearTo }))).toEqual([want]));
  it('says nothing about words on their own', () => expect(chipsOf(plan({}, { semanticQuery: 'a heist' }))).toEqual([]));
  it('names what is left out so that it is not taken for a wish, and takes it back', () => {
    const all = plan({ genres: ['Comedy'], notGenres: ['Horror', 'War'], notPeople: ['Mara Voss'] }, { avoid: ['dark', 'clowns'], semanticQuery: 'a heist' });
    expect(labels(all)).toEqual(['Comedy', 'Not Horror', 'Not War', 'Not with Mara Voss', 'Less dark', 'Less about clowns', '“a heist”']);
    const without = (label: string) => chipsOf(all).find((c) => c.label === label)?.without;
    expect(without('Not with Mara Voss')).toEqual({ ...all, filters: { ...all.filters, notPeople: [] } });
    expect(without('Not Horror')).toEqual({ ...all, filters: { ...all.filters, notGenres: ['War'] } });
    expect(without('Less dark')).toEqual({ ...all, avoid: ['clowns'] });
  });
  it('takes away one part and keeps the rest', () => {
    const all = plan({ genres: ['Comedy', 'Crime'], unwatchedOnly: true });
    expect(chipsOf(all).find((c) => c.label === 'Crime')?.without).toEqual(plan({ genres: ['Comedy'], unwatchedOnly: true }));
  });
  it('compares meaning, not wording', () => {
    expect(differs(plan({}, { semanticQuery: 'a heist' }), plan({}, { semanticQuery: 'heists' }))).toBe(false);
    expect(differs(plan({}), plan({ genres: ['Crime'] }))).toBe(true);
    expect(differs(plan({}), plan({ notGenres: ['Crime'] }))).toBe(true);
    expect(differs(plan({}, { avoid: ['dark'] }), plan({}, { avoid: ['gloomy'] }))).toBe(false);
    expect(differs(plan({}, { avoid: ['dark'] }), plan({}))).toBe(true);
  });
});

describe('listening', () => {
  const piece = (loud: number) => Float32Array.from({ length: 1600 }, (_, i) => loud * Math.sin(i / 5));
  const run = (all: number[]) => {
    const l = new Listening();
    const at = all.findIndex((loud) => l.add(piece(loud)).done);
    return { at, heard: l.heardAnything, bytes: l.pcm().length };
  };
  const times = (n: number, x: number) => Array.from({ length: n }, () => x);
  it('ends a moment after the last word, not in a short pause', () => {
    expect(run([...times(5, 0), ...times(10, 0.3), ...times(6, 0), ...times(10, 0.3), ...times(30, 0)])).toEqual({ at: 42, heard: true, bytes: 43 * 3200 });
  });
  it('gives up when nobody speaks, also in a noisy room', () => {
    expect(run(times(100, 0))).toMatchObject({ at: 59, heard: false });
    expect(run(times(100, 0.012))).toMatchObject({ at: 59, heard: false });
  });
  it('does not listen for ever', () => expect(run(times(300, 0.3))).toMatchObject({ at: 199, heard: true }));
});

describe('ratings of the viewer', () => {
  const none = { finish: [], next: [], lists: [] };
  const of = (...titles: Card[]) => tasteOf({ ...none, titles }, Date.now());
  it('count for and against, more than having watched or saved the title', () => {
    const when = { played: true, lastPlayed: new Date().toISOString() };
    const taste = of(card('five', { mine: 5 }), card('four', { mine: 4 }), card('three', { mine: 3, ...when }), card('two', { mine: 2, ...when }), card('one', { mine: 1, favourite: true }), card('none'));
    const weight = (list: { id: string; weight: number }[]) => Object.fromEntries(list.map((l) => [l.id, Math.round(l.weight * 10) / 10]));
    expect(weight(taste.liked)).toEqual({ five: 3, four: 1.5, three: 1 });
    expect(weight(taste.disliked)).toEqual({ two: 0.6, one: 1 });
    // A title that was rated is known, and one that was disliked starts no row.
    expect(taste.exclude).toEqual(['five', 'four', 'three', 'two', 'one']);
    expect(taste.seeds).toEqual(['three']);
  });
});
