import { describe, expect, it } from 'vitest';
import { channelTitles, drawOf, episodesFrom, lineupOf, type Card, type Turn } from '../src/index.ts';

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
const shuffle = { order: 'shuffle', seed: 7 } as const;
const inOrder = { order: 'order', seed: 7 } as const;
const change = (t: Turn, id: string, over: Partial<Card>): Turn => ({ ...t, episodes: t.episodes.map((e) => (e.id === id ? { ...e, ...over } : e)) });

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
  it('come before specials', () => {
    const special = card('s', { type: 'Episode', seriesId: 'a', season: 0, played: true, lastPlayed: day(20) });
    const a = show('a', 3, 1);
    expect(from({ ...a, episodes: [...a.episodes, special] })).toEqual(['a2', 'a3', 's', 'a1']);
  });
});

describe('a lineup', () => {
  it('takes turns, with each show in its own order', () => {
    expect(ids(lineupOf([show('a', 9), show('b', 9, 2, 1), show('c', 9)], inOrder, 7))).toEqual(['c1', 'a1', 'b3', 'c2', 'a2', 'b4', 'c3']);
    const line = lineupOf([show('a', 30), show('b', 30, 4), show('c', 30)], shuffle);
    expect(line).toHaveLength(40);
    for (const [id, first] of [['a', 1], ['b', 5], ['c', 1]] as const) {
      const numbers = line.filter((c) => c.seriesId === id).map((c) => c.episode);
      expect(numbers.length).toBeGreaterThanOrEqual(13);
      expect(numbers).toEqual(numbers.map((_, i) => first + i));
    }
  });
  it('does not show the same show twice in a row while there is another', () => {
    for (let seed = 0; seed < 50; seed++) {
      const line = lineupOf([show('a', 50), show('b', 50), movie('m')], { order: 'shuffle', seed });
      expect(line.every((c, i) => c.type === 'Movie' || c.seriesId !== line[i - 1]?.seriesId), `seed ${seed}`).toBe(true);
    }
  });
  it('is the same for a seed, and another for another seed', () => {
    const all = [show('a', 9), show('b', 9), show('c', 9), show('d', 9), movie('m'), movie('n')];
    expect(lineupOf(all, shuffle)).toEqual(lineupOf(all, shuffle));
    expect(ids(lineupOf(all, shuffle))).not.toEqual(ids(lineupOf(all, { ...shuffle, seed: 8 })));
  });
  it('plays finished shows again, or leaves them out', () => {
    const all = [show('a', 2, 2), show('b', 3, 1, 5)];
    expect(ids(lineupOf(all, inOrder, 6))).toEqual(['a1', 'b2', 'a2', 'b3', 'a1', 'b1']);
    expect(ids(lineupOf(all, { ...inOrder, unwatched: true }))).toEqual(['b2', 'b3']);
    expect(lineupOf([show('a', 2, 2)], { ...inOrder, unwatched: true })).toEqual([]);
  });
  it('has each movie once, watched ones last and spread between the episodes', () => {
    const seen = { played: true, lastPlayed: day(1) };
    const all = [movie('old', seen), show('a', 50), movie('m'), movie('n'), movie('o')];
    const line = ids(lineupOf(all, shuffle));
    const movies = line.filter((id) => !id.startsWith('a'));
    expect(movies.toSorted()).toEqual(['m', 'n', 'o', 'old']);
    expect(movies.at(-1)).toBe('old');
    expect(line.slice(0, 8).filter((id) => id.startsWith('a'))).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(ids(lineupOf([movie('m'), movie('old', seen)], { ...shuffle, unwatched: true }))).toEqual(['m']);
  });
  it('goes on after the show watched last, or with what is half-watched', () => {
    const all = [show('a', 5), show('b', 5, 1, 9), show('c', 5, 1, 3)];
    expect(ids(lineupOf(all, inOrder, 3))).toEqual(['c2', 'a1', 'b2']);
    // Only opened for a moment.
    expect(ids(lineupOf([change(show('a', 5), 'a1', { lastPlayed: day(25) }), ...all.slice(1)], inOrder, 3))).toEqual(['c2', 'a1', 'b2']);
    const half = { position: 60, lastPlayed: day(20) };
    expect(ids(lineupOf([...all.slice(0, 1), change(show('b', 5, 1), 'b2', half), show('c', 5)], inOrder, 3))).toEqual(['b2', 'c1', 'a1']);
    expect(ids(lineupOf([...all, movie('m'), movie('n', half)], inOrder, 2))).toEqual(['n', 'a1']);
  });
  it('does not repeat the only episode there is, and is empty without titles', () => {
    expect(ids(lineupOf([show('a', 1)], shuffle))).toEqual(['a1']);
    expect(lineupOf([], shuffle)).toEqual([]);
    expect(lineupOf([show('a', 0)], shuffle)).toEqual([]);
  });
});

describe('the titles of a channel', () => {
  const titles = [
    card('b', { type: 'Series', genres: ['Crime'] }), card('a', { genres: ['Comedy', 'Crime'], played: true }), card('c', { genres: ['Comedy'] }), card('d', { genres: ['Comedy'], hidden: true }),
  ];
  it('are those chosen, without what left the library', () => expect(ids(channelTitles(titles, { items: ['c', 'gone', 'b', 'c'] }))).toEqual(['c', 'b']));
  it('are those that match the rules, by name, without what the viewer is not interested in', () => {
    expect(ids(channelTitles(titles, { rules: {} }))).toEqual(['a', 'b', 'c']);
    expect(ids(channelTitles(titles, { rules: { genres: ['Comedy', 'Crime'] } }))).toEqual(['a']);
    expect(ids(channelTitles(titles, { rules: { genres: ['Comedy', 'Crime'], anyGenre: true, type: 'Movie' } }))).toEqual(['a', 'c']);
    expect(ids(channelTitles(titles, { rules: {}, unwatched: true }))).toEqual(['b', 'c']);
  });
  it('keep their places when one is added', () => {
    const many = Array.from({ length: 20 }, (_, i) => card(`t${i}`));
    const without = many.filter((c) => c.id !== 't5');
    expect(ids(drawOf(many, shuffle)).filter((id) => id !== 't5')).toEqual(ids(drawOf(without, shuffle)));
    expect(ids(drawOf(many, shuffle))).not.toEqual(ids(many));
  });
});
