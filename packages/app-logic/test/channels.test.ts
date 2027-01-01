import { describe, expect, it } from 'vitest';
import { ALIKE, boundaryOf, channelFor, channelTitles, closest, entriesAfter, episodesFrom, finishedAt, fitting, FLOORS, guideCells, hitsByWord, leavesOut, likeness, lineupOf, scheduleOf, START, startedAt, titleOf, type Card, type Channel, type Place } from '../src/index.ts';

interface Turn { card: Card; episodes: Card[] }

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, type: 'Movie', title: id, genres: [], overview: '', favourite: false, played: false, position: 0, ...over,
});
const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();
/** Episodes a1, a2 and so on, the first `seen` of them watched on one day after another from `since`. */
const show = (id: string, count: number, seen = 0, since = 1): Turn => ({
  card: card(id, { type: 'Series', played: count === seen }),
  episodes: Array.from({ length: count }, (_, i) => card(`${id}${i + 1}`, {
    type: 'Episode', seriesId: id, season: 1, episode: i + 1, ...(i < seen ? { played: true, lastPlayed: day(since + i) } : {}),
  })),
});
const movie = (id: string, over: Partial<Card> = {}): Turn => ({ card: card(id, over), episodes: [] });
const ids = (cards: readonly Card[]) => cards.map((c) => c.id);
const settings = { seed: 7 };
const lineup = (all: readonly Turn[], place: Place = START, entries = 40, o: { seed: number; unwatched?: boolean } = settings) => {
  const { entries: line, missing } = lineupOf(all.map((t) => t.card), new Map(all.map((t) => [t.card.id, t.episodes])), o, place, entries);
  expect(missing).toEqual([]);
  return line;
};
const played = (t: Turn, id: string, at: number): Turn => (t.card.id === id ? { ...t, card: { ...t.card, played: true, lastPlayed: day(at) } } : change(t, id, { played: true, position: 0, lastPlayed: day(at) }));
const change = (t: Turn, id: string, over: Partial<Card>): Turn => ({ ...t, episodes: t.episodes.map((e) => (e.id === id ? { ...e, ...over } : e)) });

it('makes a channel for what was searched, called like that', () => {
  expect(channelFor('cosy films', ['a', 'b'])).toEqual({ title: 'Cosy films', seed: expect.any(Number), items: ['a', 'b'], alike: true });
  expect(channelFor('x'.repeat(140), []).title).toHaveLength(100);
});

/** One was seen just now, one is half-watched, and one has no season at all. */
const withSpecials = (t: Turn): Turn => {
  const special = (id: string, over: Partial<Card>) => card(id, { type: 'Episode', seriesId: t.card.id, ...over });
  return { ...t, episodes: [...t.episodes, special('s1', { season: 0, played: true, lastPlayed: day(20) }), special('s2', { season: 0, position: 60, lastPlayed: day(21) }), special('s3', {})] };
};

describe('the episodes of a show', () => {
  const from = (t: Turn, unwatched = false) => ids(episodesFrom(t.episodes, unwatched));
  it('go on after the last one watched', () => {
    expect(from(show('a', 4))).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(from(show('a', 4, 2))).toEqual(['a3', 'a4', 'a1', 'a2']);
    expect(from(show('a', 4, 2), true)).toEqual(['a3', 'a4']);
  });
  it('begin with one that is half-watched, unless another was watched since', () => {
    expect(from(change(show('a', 4, 1), 'a3', { position: 60, lastPlayed: day(9) }))[0]).toBe('a3');
    expect(from(change(show('a', 4, 3, 5), 'a4', { position: 60, lastPlayed: day(2) }))[0]).toBe('a4');
    expect(from(change(change(show('a', 4, 3, 5), 'a1', { played: false, position: 60, lastPlayed: day(2) }), 'a4', {}))[0]).toBe('a4');
  });
  it('start again once all are watched, and go on with that too', () => {
    expect(from(show('a', 3, 3))).toEqual(['a1', 'a2', 'a3']);
    expect(from(change(show('a', 3, 3), 'a1', { lastPlayed: day(20) }))).toEqual(['a2', 'a3', 'a1']);
    expect(from(change(show('a', 3, 3), 'a2', { lastPlayed: day(20), position: 60 }))[0]).toBe('a2');
    expect(from(show('a', 3, 3), true)).toEqual([]);
  });
  it('leave specials out, which change nothing about the rest', () => {
    for (const a of [show('a', 3, 1), show('a', 3, 3)]) {
      expect(from(withSpecials(a))).toEqual(from(a));
      expect(from(withSpecials(a), true)).toEqual(from(a, true));
    }
  });
  it('take what there is when no episode has a numbered season, so the show still gets its turn', () => {
    const loose = (id: string, over: Partial<Card> = {}) => card(id, { type: 'Episode', seriesId: 'a', ...over });
    expect(from({ card: card('a', { type: 'Series' }), episodes: [loose('x1')] })).toEqual(['x1']);
    expect(from({ card: card('a', { type: 'Series' }), episodes: [loose('x1', { played: true, lastPlayed: day(3) }), loose('x2'), loose('s', { season: 0 })] })).toEqual(['x2', 'x1']);
    expect(from({ card: card('a', { type: 'Series' }), episodes: [loose('s', { season: 0 })] })).toEqual([]);
    expect(from({ card: card('a', { type: 'Series' }), episodes: [loose('x1', { played: true })] }, true)).toEqual([]);
    const a = { card: card('a', { type: 'Series' }), episodes: [loose('x1')] };
    expect(lineupOf([a.card], new Map([['a', a.episodes]]), { seed: 1 }, START, 3).entries.map((e) => e.id)).toEqual(['x1', 'x1', 'x1']);
  });
});

describe('a lineup', () => {
  const many = [...Array.from({ length: 50 }, (_, i) => show(`s${i}x`, 3)), ...Array.from({ length: 20 }, (_, i) => movie(`m${i}`))];
  it('gives every title a turn before any comes round again, however many there are', () => {
    const line = lineup(many, START, 210);
    for (const round of [0, 1, 2]) {
      const turn = line.slice(round * 70, (round + 1) * 70);
      expect(new Set(turn.map(titleOf)).size).toBe(70);
      expect(turn.every((e) => e.round === round)).toBe(true);
    }
    // Another order each time round, and a show goes on with its next episode.
    expect(line.slice(0, 70).map(titleOf)).not.toEqual(line.slice(70, 140).map(titleOf));
    expect(ids(line.filter((e) => e.seriesId === 's7x'))).toEqual(['s7x1', 's7x2', 's7x3']);
  });
  it('gets to all of them in stretches too, from where the viewer is', () => {
    let place = START;
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const line = lineup(many, place);
      seen.push(...line.map(titleOf));
      for (const e of line) place = finishedAt(startedAt(many.map((t) => t.card), 7, place, e, day(1)), titleOf(e), day(1));
    }
    expect(new Set(seen.slice(0, 70)).size).toBe(70);
    expect(new Set(seen.slice(70, 140)).size).toBe(70);
  });
  it('never ends, starts a show again after its last episode, and does not play one title twice in a row', () => {
    for (let seed = 0; seed < 50; seed++) {
      const line = lineup([show('a', 2), show('b', 3, 3), movie('m')], START, 100, { seed });
      expect(line).toHaveLength(100);
      expect(line.every((e, i) => titleOf(e) !== (line[i - 1] && titleOf(line[i - 1] as Card))), `seed ${seed}`).toBe(true);
      expect(ids(line.filter((e) => e.seriesId === 'a')).slice(0, 4)).toEqual(['a1', 'a2', 'a1', 'a2']);
    }
    expect(ids(lineup([movie('m')], START, 3))).toEqual(['m', 'm', 'm']);
  });
  it('is the same for a seed, another for another seed, and keeps its order when a title is added', () => {
    expect(lineup(many)).toEqual(lineup(many));
    expect(ids(lineup(many))).not.toEqual(ids(lineup(many, START, 40, { seed: 8 })));
    const line = lineup(many, START, 70);
    const more = lineup([movie('new'), ...many], START, 71);
    expect(more.map((e) => e.id)).toContain('new');
    expect(ids(more.filter((e) => e.id !== 'new'))).toEqual(ids(line));
  });
  it('leaves out what was watched when asked to, and then does end', () => {
    const all = [show('a', 3, 1), show('b', 2, 2), movie('m'), movie('old', { played: true })];
    const line = lineup(all, START, 40, { seed: 7, unwatched: true });
    expect(ids(line).toSorted()).toEqual(['a2', 'a3', 'm']);
    expect(ids(line).indexOf('a2')).toBeLessThan(ids(line).indexOf('a3'));
    expect(lineup([show('b', 2, 2)], START, 40, { seed: 7, unwatched: true })).toEqual([]);
  });
  it('is empty without titles, and passes over a show without episodes', () => {
    expect(lineup([])).toEqual([]);
    expect(lineup([show('a', 0)])).toEqual([]);
    expect(ids(lineup([show('a', 0), movie('m')], START, 2))).toEqual(['m', 'm']);
  });
  it('has no specials, and no turn for a show that has nothing else', () => {
    const all = [show('a', 3), show('b', 2), movie('m')];
    const only: Turn = { card: card('only', { type: 'Series' }), episodes: [card('s', { type: 'Episode', seriesId: 'only', season: 0 })] };
    expect(ids(lineup([withSpecials(all[0] as Turn), withSpecials(all[1] as Turn), all[2] as Turn, only], START, 30))).toEqual(ids(lineup(all, START, 30)));
    expect(lineup([only])).toEqual([]);
  });
  it('asks only for the episodes that it needs', () => {
    const cards = many.map((t) => t.card);
    const { missing, entries } = lineupOf(cards, new Map(), settings, START, 5);
    expect(entries).toEqual([]);
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.length).toBeLessThanOrEqual(5);
  });
});

describe('the place on a channel', () => {
  const all = [show('a', 9), show('b', 9), show('c', 9), movie('m'), movie('n')];
  const cards = all.map((t) => t.card);
  const line = lineup(all, START, 12);
  const watch = (turns: Turn[], id: string, at: number) => turns.map((t) => (t.card.id === id || t.episodes.some((e) => e.id === id) ? played(t, id, at) : t));
  it('stays at what is being watched, and moves on once that is over', () => {
    const [first] = line;
    const place = startedAt(cards, 7, START, first as (typeof line)[0], day(5));
    expect(ids(lineup(all, place, 12))).toEqual(ids(line));
    const id = first?.id ?? '';
    const after = lineup(watch(all, id, 5), finishedAt(place, titleOf(first as Card), day(5)), 11);
    expect(ids(after)).toEqual(ids(line.slice(1)));
  });
  it('begins with the entry that was pressed, also one of the next time round', () => {
    for (const at of [3, 7]) {
      const entry = line[at] as (typeof line)[0];
      const now = lineup(all, startedAt(cards, 7, START, entry, day(5)), 5);
      expect(now[0]).toMatchObject({ id: entry.id, round: entry.round });
      expect(now.slice(0, 5 - (at % 5)).map(titleOf)).toEqual(line.slice(at, at + 5 - (at % 5)).map(titleOf));
    }
  });
  it('does not move with what is watched elsewhere, once it was shown', () => {
    const { episodes } = lineupOf(cards, new Map(all.map((t) => [t.card.id, t.episodes])), settings, START, 12);
    const elsewhere = watch(watch(watch(all, 'a1', 3), 'b1', 4), 'm', 5);
    expect(ids(lineup(elsewhere, { ...START, episodes }, 12))).toEqual(ids(line));
    expect(ids(lineup(elsewhere, START, 12))).not.toEqual(ids(line));
  });
  it('keeps an episode of a rerun that was only opened for a moment', () => {
    const again = [show('a', 3, 3, 1)];
    const [first] = lineup(again, START, 1);
    const place = startedAt([show('a', 3, 3).card], 7, START, first as NonNullable<typeof first>, day(9));
    expect(ids(lineup([change(again[0] as Turn, 'a1', { lastPlayed: day(9) })], place, 2))).toEqual(['a1', 'a2']);
  });
});

describe('the titles of a channel', () => {
  const titles = [
    card('b', { type: 'Series', genres: ['Crime'] }), card('a', { genres: ['Comedy', 'Crime'], played: true }), card('c', { genres: ['Comedy'] }), card('d', { genres: ['Comedy'], hidden: true }),
  ];
  it('are those chosen, without what left the library', () => expect(ids(channelTitles(titles, { items: ['c', 'gone', 'b', 'c'] }, new Map([['c', ['a']]])))).toEqual(['c', 'b']));
  it('are those that match the rules, by name, without what the viewer is not interested in', () => {
    expect(ids(channelTitles(titles, { rules: {} }))).toEqual(['a', 'b', 'c']);
    expect(ids(channelTitles(titles, { rules: { genres: ['Comedy', 'Crime'] } }))).toEqual(['a']);
    expect(ids(channelTitles(titles, { rules: { genres: ['Comedy', 'Crime'], anyGenre: true, type: 'Movie' } }))).toEqual(['a', 'c']);
    expect(ids(channelTitles(titles, { rules: {}, unwatched: true }))).toEqual(['b', 'c']);
  });
  it('leave out genres, also of what comes to the library later, but not what the viewer chose', () => {
    const c = { rules: {}, notGenres: ['crime'] };
    expect(ids(channelTitles(titles, c))).toEqual(['c']);
    expect(ids(channelTitles([...titles, card('e', { genres: ['Crime'] }), card('f')], c))).toEqual(['c', 'f']);
    const alike = new Map([['b', ['a', 'c']], ['c', ['a']]]);
    expect(ids(channelTitles(titles, { items: ['b', 'c'], alike: true }, alike))).toEqual(['b', 'c', 'a']);
    expect(ids(channelTitles(titles, { items: ['b', 'c'], alike: true, notGenres: ['Crime'] }, alike))).toEqual(['b', 'c']);
    expect([leavesOut({ rules: {}, notGenres: ['Crime', 'War'] } as never), leavesOut({ items: ['b'], notGenres: ['Crime'] }), leavesOut({ items: ['b'], alike: true, notGenres: [] })]).toEqual(['Not Crime or War', '', '']);
  });
  it('are filled up with titles like those chosen, each bringing one in turn', () => {
    const c = { items: ['c', 'b'], alike: true };
    expect(ids(channelTitles(titles, c, new Map([['c', ['d', 'b', 'a']], ['b', ['gone', 'a']]])))).toEqual(['c', 'b', 'a']);
    const lots = Array.from({ length: 80 }, (_, i) => card(`t${i}`));
    const range = (from: number) => Array.from({ length: 40 }, (_, i) => `t${from + i}`);
    const on = ids(channelTitles(lots, { items: ['t0', 't79'], alike: true }, new Map([['t0', range(1)], ['t79', range(39)]])));
    expect(on).toHaveLength(2 + ALIKE);
    expect(on.slice(0, 6)).toEqual(['t0', 't79', 't1', 't39', 't2', 't40']);
    // One with little to offer leaves its share to the other.
    expect(channelTitles(lots, { items: ['t0', 't79'], alike: true }, new Map([['t0', range(1)], ['t79', ['t50']]]))).toHaveLength(2 + ALIKE);
  });
});

describe('what may join a channel', () => {
  /** A title with these genres, for that audience. */
  const t = (genres: string[], certificate?: string, over: Partial<Card> = {}) => card(genres.join() + (certificate ?? ''), { genres, ...(certificate ? { certificate } : {}), ...over });
  const joins = (seeds: Card[], c: Card) => boundaryOf(seeds)(c);
  const [middle, office] = [t(['Comedy'], 'TV-PG', { type: 'Series', year: 2009 }), t(['Comedy'], 'TV-14', { type: 'Series', year: 2005 })];
  const spies = ['Comedy', 'Action', 'Adventure', 'Animation'];
  const school = ['Animation', 'Comedy', 'Drama', 'Family'];
  it('keeps an animated comedy for adults off a family sitcom, and a cartoon for children off an office one', () => {
    expect(joins([middle], t(spies, 'TV-MA'))).toBe(false);
    expect(joins([office], t(school, 'TV-Y7'))).toBe(false);
    // Each for two reasons, of which one is enough.
    expect(joins([middle], t(spies))).toBe(false);
    expect(joins([middle], t(['Comedy', 'Action', 'Adventure'], 'TV-MA'))).toBe(false);
    expect(joins([office], t(school))).toBe(false);
    expect(joins([office], t(['Comedy', 'Drama', 'Family'], 'TV-Y7'))).toBe(false);
    expect(joins([middle], office) && joins([office], middle)).toBe(true);
  });
  it('has animated titles only beside animated ones, and both where it starts from both', () => {
    const cartoon = t(['Animation', 'Comedy']);
    expect(joins([cartoon], cartoon)).toBe(true);
    expect(joins([cartoon], t(['Comedy']))).toBe(false);
    expect([cartoon, t(['Comedy'])].map((c) => joins([cartoon, middle], c))).toEqual([true, true]);
  });
  it.each(['Horror', 'Documentary', 'Reality', 'Game Show', 'Talk Show', 'News', 'War', 'Western', 'Music', 'Sport', "Children's"])('treats %s in the same way', (genre) => {
    expect(joins([t(['Comedy'])], t(['Comedy', genre]))).toBe(false);
    expect(joins([t(['Comedy', genre])], t(['Comedy']))).toBe(false);
    expect(joins([t(['Comedy', genre])], t(['Comedy', genre]))).toBe(true);
    expect(joins([t(['Comedy', genre]), t(['Comedy'])], t(['Comedy']))).toBe(true);
  });
  it('knows a genre by its other names, and lets Drama or Family pass', () => {
    expect(joins([t(['Comedy', 'Reality-TV'])], t(['Comedy', 'Reality']))).toBe(true);
    expect(joins([t(['Comedy'])], t(['Comedy', 'Drama', 'Family']))).toBe(true);
  });
  it('goes by the genres the server lists, except that a tag is enough for animation', () => {
    expect(joins([t(['Sci-fi'])], t(['Sci-fi', 'Western'], undefined, { matched: ['Western'] }))).toBe(true);
    expect(joins([t(['Sci-fi', 'Western'], undefined, { matched: ['Western'] })], t(['Sci-fi']))).toBe(true);
    expect(joins([t(['Comedy'])], t(['Comedy', 'Animation'], undefined, { matched: ['Animation'] }))).toBe(false);
  });
  it('takes a genre the viewer added like one from a tag, and goes by the ones they took away', () => {
    const own = { byHand: { added: ['Western'], removed: [] } };
    expect(joins([t(['Sci-fi'])], t(['Sci-fi', 'Western'], undefined, own))).toBe(true);
    expect(joins([t(['Comedy'])], t(['Comedy', 'Animation'], undefined, { byHand: { added: ['Animation'], removed: [] } }))).toBe(false);
    // Added, it is something in common.
    expect(joins([t(['Western'])], t(['Drama']))).toBe(false);
    expect(joins([t(['Drama', 'Mystery'])], t(['Crime', 'Mystery'], undefined, { byHand: { added: ['Mystery'], removed: [] } }))).toBe(true);
  });
  it('needs a genre in common, where both have any', () => {
    expect(joins([t(['Comedy'])], t(['Drama']))).toBe(false);
    expect(joins([t(['Comedy']), t(['Drama'])], t(['Drama', 'Romance']))).toBe(true);
    expect(joins([t(['Comedy'])], t([])) && joins([t([])], t(['Drama']))).toBe(true);
  });
  it('is for the same audience, or the next one up or down', () => {
    const fits = (...seeds: string[]) => ['TV-Y7', 'TV-PG', 'PG-13', 'R'].map((c) => joins(seeds.map((s) => t(['Comedy'], s)), t(['Comedy'], c)));
    expect(fits('G')).toEqual([true, true, false, false]);
    expect(fits('TV-PG')).toEqual([true, true, true, false]);
    expect(fits('TV-14')).toEqual([false, true, true, true]);
    expect(fits('TV-MA')).toEqual([false, false, true, true]);
    // From the youngest to the oldest of several.
    expect(fits('PG', 'PG-13')).toEqual([true, true, true, true]);
    expect(fits('PG-13', 'R')).toEqual([false, true, true, true]);
  });
  it('is not limited by a rating that is missing or says nothing', () => {
    for (const c of [undefined, 'NR', 'Not Rated', 'Approved', '???']) {
      expect(joins([middle], t(['Comedy'], c))).toBe(true);
      expect(joins([t(['Comedy'], c)], t(['Comedy'], 'R')) && joins([t(['Comedy'], c)], t(['Comedy'], 'TV-Y'))).toBe(true);
      expect(joins([t(['Comedy'], c), middle], t(['Comedy'], 'R'))).toBe(false);
    }
  });
  it('holds for what fills a channel, and not for what the viewer chose', () => {
    const [seed, spy, twin] = [{ ...middle, id: 'seed' }, t(spies, 'TV-MA', { id: 'spy' }), t(['Comedy'], 'TV-PG', { id: 'twin' })];
    const on = (items: string[]) => ids(channelTitles([seed, spy, twin], { items, alike: true }, new Map([['seed', ['spy', 'twin']]])));
    expect(on(['seed'])).toEqual(['seed', 'twin']);
    expect(on(['seed', 'spy'])).toEqual(['seed', 'spy', 'twin']);
    // Rules are what the viewer chose too.
    expect(ids(channelTitles([seed, spy], { rules: { genres: ['Comedy'] } })).toSorted()).toEqual(['seed', 'spy']);
  });
});

describe('titles taken off a channel', () => {
  const titles = ['a', 'b', 'c', 'd'].map((id) => card(id, { genres: ['Comedy'] }));
  it('stay off it, however they would get on', () => {
    const alike = new Map([['a', ['b', 'c', 'd']]]);
    expect(ids(channelTitles(titles, { items: ['a'], alike: true, without: ['c'] }, alike))).toEqual(['a', 'b', 'd']);
    expect(ids(channelTitles(titles, { items: ['a', 'b'], without: ['b'] }))).toEqual(['a']);
    expect(ids(channelTitles(titles, { rules: {}, without: ['a', 'gone'] }))).toEqual(['b', 'c', 'd']);
    // It still says what the channel is like.
    expect(ids(channelTitles(titles, { items: ['a'], alike: true, without: ['a'] }, alike))).toEqual(['b', 'c', 'd']);
  });
  it('take their place along, and leave the others where they were', () => {
    const all = [show('a', 4), show('b', 4), show('c', 4), movie('m'), movie('n')];
    const cards = all.map((t) => t.card);
    const line = lineup(all, START, 10);
    const first = line[0] as (typeof line)[0];
    const place = startedAt(cards, 7, START, first, day(5));
    const gone = lineup(all.filter((t) => t.card.id !== titleOf(first)), place, 4);
    expect(gone.map(titleOf)).toEqual(line.slice(1, 5).map(titleOf));
    expect(gone.some((e) => titleOf(e) === titleOf(first))).toBe(false);
  });
});

describe('likeness without an index', () => {
  const seed = card('seed', { genres: ['Mystery', 'Thriller'], year: 2019, overview: 'A lighthouse keeper finds a boat with no crew' });
  const like = (others: Card[]) => likeness([seed, ...others])(seed, 0).map((h) => h.id);
  it('goes by how much of both genre lists is shared, not by how many genres there are', () => {
    expect(like([card('all', { genres: ['Mystery', 'Thriller', 'Drama', 'Comedy', 'Family', 'Action'] }), card('one', { genres: ['Thriller'] }), card('both', { type: 'Series', genres: ['Thriller', 'Mystery'] }), card('none', { genres: ['Family'] })])).toEqual(['both', 'one', 'all']);
  });
  it('has floors that weak matches do not reach, so a channel is small instead', () => {
    const sitcom = card('sitcom', { genres: ['Comedy'], year: 2009, rating: 7.5 });
    const same = { year: 2009, rating: 7.5 };
    const others = [
      card('same genre, long ago', { genres: ['Comedy'], year: 1960 }), card('two thirds of the genres', { genres: ['Comedy', 'Drama'], ...same }),
      card('one of three genres', { genres: ['Comedy', 'Drama', 'Romance', 'Crime'], ...same }), card('only its age', { genres: ['Horror'], ...same }),
    ];
    const at = (reach: keyof typeof FLOORS) => likeness([sitcom, ...others])(sitcom, FLOORS[reach].words).map((h) => h.id);
    expect(at('close')).toEqual(['same genre, long ago']);
    expect(at('normal')).toEqual(['same genre, long ago', 'two thirds of the genres']);
    expect(at('wide')).toEqual(['same genre, long ago', 'two thirds of the genres', 'one of three genres']);
  });
  it('counts rare words that both descriptions have, and age', () => {
    const genres = ['Thriller'];
    expect(like([card('old', { genres, year: 1950 }), card('near', { genres, year: 2015 }), card('said', { genres, year: 1950, overview: 'The lighthouse and its keeper' })])).toEqual(['said', 'near', 'old']);
    expect(like([card('words', { genres: ['Drama'], overview: 'An empty boat near a lighthouse' }), card('common', { overview: 'He finds a story with their family' })])).toEqual(['words']);
  });
});

describe('the times in the guide', () => {
  const NOW = Date.UTC(2026, 0, 1, 20);
  const minutes = (all: Card[]) => scheduleOf(all, NOW).map((s) => [(s.start - NOW) / 60_000, (s.end - NOW) / 60_000]);
  it('follow each other without gaps, with a sensible length where none is known', () => {
    expect(minutes([card('a', { duration: 1800 }), card('m'), card('e', { type: 'Episode' }), card('b', { duration: 600 })])).toEqual([[0, 30], [30, 130], [130, 175], [175, 185]]);
  });
  it('began earlier for one that is half-watched, and count only what is left of a later one', () => {
    expect(minutes([card('a', { duration: 3600, position: 1200 }), card('b', { duration: 3600, position: 600 }), card('c', { duration: 60 })])).toEqual([[-20, 40], [40, 90], [90, 91]]);
  });
  it('stand with the name of what is on, and with how far the viewer is in the first', () => {
    const [a, b] = guideCells([
      card('e', { type: 'Episode', seriesTitle: 'The Show', season: 1, episode: 2, duration: 3600, position: 1200 }), card('m', { year: 1999, genres: ['Drama', 'War'], duration: 3600, position: 600 }),
    ], NOW);
    expect(a).toMatchObject({ name: 'The Show', more: 'S1 E2 · e', part: { seen: '20 min', left: '40 min' }, when: expect.stringContaining(' – ') });
    expect(b).toMatchObject({ name: 'm', more: '1999 · Drama' });
    expect(b).not.toHaveProperty('part');
  });
  it('go on after an entry, by its time round, and from the start once that is behind', () => {
    const line = [{ id: 'a', round: 0 }, { id: 'b', round: 0 }, { id: 'a', round: 1 }, { id: 'b', round: 1 }];
    expect(entriesAfter(line, { id: 'a', round: 1 })).toEqual([{ id: 'b', round: 1 }]);
    expect(entriesAfter(line.slice(1), { id: 'a', round: 0 })).toEqual(line.slice(1));
  });
});

describe('finding a channel', () => {
  const channel = (id: string, on: string[], over: Partial<Channel> = {}) => ({ channel: { id, title: id, seed: 1, items: on, ...over } as Channel, on });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `t${from + i}`);
  const hits = range(0, 40).map((id, i) => ({ id, score: 1 / (60 + i) }));
  const find = (all: ReturnType<typeof channel>[], text = 'space adventures', genres?: string[]) => fitting(all, text, { hits, genres, library: 100 });
  it('goes by how many of the best titles are on it, with the best three as the reason', () => {
    const fits = find([channel('few', ['t1', ...range(60, 63)]), channel('most', ['t9', 't4', 't0', 't2', 't3', 't70']), channel('one weak', ['t3']), channel('none', range(30, 60))]);
    expect(fits.map((f) => f.id)).toEqual(['most', 'few']);
    expect(fits[0]?.titles).toEqual(['t0', 't2', 't3']);
  });
  it('does not find one that has everything, which fits only by chance', () => {
    expect(find([channel('all', range(0, 100)), channel('some', range(0, 10))]).map((f) => f.id)).toEqual(['some']);
  });
  it('counts the name, and the genres of the rules', () => {
    const by = [channel('Space nights', []), channel('Space adventure', []), channel('Laughs', [], { items: undefined, rules: { genres: ['Sci-fi', 'Comedy'] } })];
    expect(find(by).map((f) => f.id)).toEqual(['Space adventure', 'Space nights']);
    expect(find(by, 'scary', ['Comedy'])).toMatchObject([{ id: 'Laughs', titles: [], genres: ['Comedy'] }]);
    expect(find(by, 'a few comedies')).toMatchObject([{ id: 'Laughs', genres: ['Comedy'] }]);
  });
  it('takes a name that was typed for that title alone', () => {
    const named = [{ id: 't50', score: 0.95 }, ...hits];
    expect(fitting([channel('has it', ['t50']), channel('everything', range(0, 100)), channel('others', range(0, 10))], 'x', { hits: named, library: 100 }).map((f) => f.id)).toEqual(['has it', 'everything']);
    expect(closest(named).map((h) => h.id)).toEqual(['t50']);
  });
  it('looks for the words where there is no index: all of them, or else any', () => {
    const titles = [card('a', { genres: ['Comedy'], overview: 'A petrol station heist' }), card('b', { overview: 'An old petrol pump' }), card('c', { overview: 'Nothing of note' })];
    const found = (text: string) => hitsByWord(titles, text).map((h) => h.id);
    expect(found('something with a petrol station')).toEqual(['a']);
    expect(found('comedies about petrol prices')).toEqual(['a', 'b']);
    expect(found('zebra')).toEqual([]);
  });
});
