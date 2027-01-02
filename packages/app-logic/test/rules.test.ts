import { expect, it } from 'vitest';
import { choicesFor, leaveOutFor, leavesOut, toggled, withRules, wordsFor, type Card, type ChannelDraft } from '../src/index.ts';

const card = (id: string, genres: string[], over: Partial<Card> = {}): Card => ({ id, type: 'Movie', title: id, genres, overview: '', favourite: false, played: false, position: 0, year: 1994, ...over });
const TITLES = [card('a', ['Comedy', 'Horror']), card('b', ['Comedy'], { type: 'Series' }), card('c', ['Comedy', 'War'], { played: true }), card('d', ['Drama'], { year: 2003 }), card('e', ['Horror'], { hidden: true })];
const draft = (over: Partial<ChannelDraft> = {}) => ({ title: '', seed: 1, rules: {}, ...over }) as ChannelDraft;

it('says the rules in words', () => {
  expect(wordsFor({})).toBe('Movies and shows');
  expect(wordsFor({ type: 'Movie', genres: ['Comedy', 'War'], anyGenre: true, decades: [1990], ratings: [8], runtimes: [90] })).toBe('Movies · Comedy or War · 1990s · Rating 7.1 – 8 · 1 to 1½ hours');
  expect(wordsFor({ type: 'Series', genres: ['Comedy', 'War'] })).toBe('Shows · Comedy and War');
});
it('does not leave out a genre that is asked for', () => {
  const c = withRules(draft({ notGenres: ['Horror', 'War'] }), { genres: ['War'] });
  expect(c.rules).toEqual({ genres: ['War'] });
  expect(leavesOut(c)).toBe('Not Horror');
  // The other rules stay.
  expect(withRules(c, { type: 'Movie' }).rules).toEqual({ genres: ['War'], type: 'Movie' });
  expect(toggled(toggled(['a'], 'b'), 'a')).toEqual(['b']);
});
it('counts what each choice would show, beside what is left out', () => {
  const genres = (c: ChannelDraft) => Object.fromEntries(choicesFor(TITLES, c).genres.map((g) => [g.value, g.count]));
  expect(genres(draft())).toEqual({ Comedy: 3, Drama: 1, Horror: 1, War: 1 });
  expect(genres(draft({ notGenres: ['War'] }))).toEqual({ Comedy: 2, Drama: 1, Horror: 1 });
  expect(genres(draft({ unwatched: true, rules: { type: 'Movie' } }))).toEqual({ Comedy: 1, Drama: 1, Horror: 1 });
});
it('offers to leave out what would be on the channel, and what is left out already', () => {
  const out = (c: ChannelDraft) => Object.fromEntries(leaveOutFor(TITLES, c).map((g) => [g.value, g.count]));
  expect(out(draft({ rules: { genres: ['Comedy'] }, notGenres: ['War'] }))).toEqual({ Horror: 1, War: 1 });
  expect(out(draft({ rules: { genres: ['Drama'] }, notGenres: ['War'] }))).toEqual({ War: 0 });
  // Anything can join a channel that fills itself.
  expect(out({ title: '', seed: 1, items: ['d'], alike: true })).toEqual({ Comedy: 3, Drama: 1, Horror: 1, War: 1 });
});
