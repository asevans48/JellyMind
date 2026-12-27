import { describe, expect, it } from 'vitest';
import { correct, TitleIndex, type IndexItem } from '../src/index.ts';

const item = (title: string): IndexItem => ({ id: title, type: 'Movie', title, genres: [], tags: [], people: [], studios: [], overview: '', collections: [] });
const vocabulary = {
  titles: new TitleIndex(['Night Ferry', 'The Long Orbit', 'Low Tide', 'Copper Wire II', 'Kite Season', 'Monolith 9', 'Hollow Pines', 'Glass Harbor'].map(item)),
  people: new Map(['Mara Voss', 'Teo Lindqvist', 'Ivo Harrow'].map((p) => [p.toLowerCase(), p])),
};
const fixed = (heard: string) => correct(heard, vocabulary);

describe('what was misheard', () => {
  it.each([
    ['Play night ferry.', 'play night ferry'], ['Place night fairy.', 'play Night Ferry'], ['Clay the longer bit.', 'play The Long Orbit'],
    ['Play copper wire too.', 'play Copper Wire II'], ['Play monolith nine', 'play Monolith 9'], ['Please hollow points', 'play Hollow Pines'],
    ['Something like kite season, something like kite sea', 'something like kite season'], ['Something light glass harbour', 'something like Glass Harbor'],
    ['Movies with Marvos.', 'movies with Mara Voss'], ['Movies would tail lindquist', 'movies with Teo Lindqvist'],
    ['And watched comedies from the 90s.', 'unwatched comedies from the 90s'],
    ['On watch drama under two hours', 'unwatched drama under two hours'],
  ])('"%s" is "%s"', (heard, want) => expect(fixed(heard)).toBe(want));
  it.each([
    'Something funny for tonight', 'Play something funny', 'A detective show', 'Movies with a twist at the end', 'Something with a happy ending', 'Pause', 'Skip the intro',
    'Go back thirty seconds', 'Something like that one with the dog', 'Friends on a trip that goes wrong', 'Movies with my kids', 'Next episode',
  ])('leaves "%s" alone', (heard) => expect(fixed(heard)).toBe(heard));
  it('answers silence with nothing', () => expect(fixed('  ')).toBe(''));
});
