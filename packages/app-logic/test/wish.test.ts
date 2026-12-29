import { describe, expect, it } from 'vitest';
import { readWish } from '../src/index.ts';

const HAS = ['Action', 'Comedy', 'Drama', 'Game Show', 'Horror', 'Animation', 'Sci-fi', 'Romance', 'Family'];
describe('reading what a channel should play', () => {
  it.each([
    ['comedy', { genres: ['Comedy'] }], ['90s horror movies', { genres: ['Horror'], decades: [1990], type: 'Movie' }], ['animated shows', { genres: ['Animation'], type: 'Series' }],
    ['action movies from the 80s and 90s', { genres: ['Action'], decades: [1980, 1990], type: 'Movie' }], ['movies from the nineties', { decades: [1990], type: 'Movie' }],
    ['comedies and dramas', { genres: ['Comedy', 'Drama'], anyGenre: true }], ['romantic comedies', { genres: ['Comedy', 'Romance'] }], ['sci-fi', { genres: ['Sci-fi'] }],
    ['science fiction films of the 2000s', { genres: ['Sci-fi'], decades: [2000], type: 'Movie' }], ['sitcoms', { genres: ['Comedy'], type: 'Series' }],
    ['movies and shows', {}], ['game shows', { genres: ['Game Show'] }], ['kids movies', { genres: ['Family'], type: 'Movie' }],
    ['comedies under 2 hours', { genres: ['Comedy'], runtimes: [60, 90, 120] }],
  ])('%s', (text, rules) => expect(readWish(text, HAS)).toEqual({ rules, left: '', notes: [] }));
  it('says what is left over, and where a rule is not quite what was said', () => {
    expect(readWish('90s comedies about friends', HAS)).toMatchObject({ rules: { genres: ['Comedy'], decades: [1990] }, left: 'friends' });
    expect(readWish('unwatched horror')).toMatchObject({ rules: { genres: ['Horror'] }, unwatched: true, left: '' });
    expect(readWish('horror I have not seen')).toMatchObject({ rules: { genres: ['Horror'] }, unwatched: true, left: '' });
    expect(readWish('comedies from 1994')).toMatchObject({ rules: { decades: [1990] }, left: '', notes: ['Channels go by whole decades, so 1994 became the 1990s'] });
    expect(readWish('early 80s action').notes).toHaveLength(1);
    expect(readWish('action under 100 minutes')).toMatchObject({ rules: { runtimes: [60, 90] }, notes: ['Channels go by ranges of length, so it takes titles up to 90 minutes'] });
    expect(readWish('The Office')).toEqual({ rules: {}, left: 'office', notes: [] });
  });
});
