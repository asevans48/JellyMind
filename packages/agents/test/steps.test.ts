import { describe, expect, it } from 'vitest';
import { listName, plain } from '../src/draft.ts';
import { isJob, readSteps, takeCount } from '../src/steps.ts';

const LISTS = ['Friday Night', 'Best in Show', 'Rainy Days', 'Road to Nowhere', 'Lost at Sea'].map(plain);
const known = (name: string) => LISTS.includes(plain(listName(name))) || LISTS.includes(plain(name));
const read = (text: string, last = false) => readSteps(text, known, last);

describe('reading a job without a model', () => {
  it.each([
    ['create a playlist called Rainy Mondays with cosy comedies under 2 hours', [{ do: 'create', kind: 'playlist', title: 'Rainy Mondays', find: 'cosy comedies under 2 hours' }]],
    ['Please make me a new collection of heist movies.', [{ do: 'create', kind: 'collection', title: 'Heist movies', find: 'heist movies' }]],
    ['make a Halloween playlist', [{ do: 'create', kind: 'playlist', title: 'Halloween', find: 'Halloween' }]],
    ['make a Halloween playlist with 10 horror movies', [{ do: 'create', kind: 'playlist', title: 'Halloween', find: '10 horror movies' }]],
    ['create a playlist called "Best of the 90s"', [{ do: 'create', kind: 'playlist', title: 'Best of the 90s' }]],
    ['create a playlist of unwatched thrillers called Late nights', [{ do: 'create', kind: 'playlist', title: 'Late nights', find: 'unwatched thrillers' }]],
    ['make a playlist of space movies and call it Orbit', [{ do: 'create', kind: 'playlist', title: 'Space movies', find: 'space movies' }, { do: 'rename', title: 'Orbit' }]],
    ['add Night Ferry to Rainy Days', [{ do: 'add', list: 'Rainy Days', find: 'Night Ferry' }]],
    ['put Glass Harbor in the best in show playlist', [{ do: 'add', list: 'the best in show playlist', find: 'Glass Harbor' }]],
    ['add The Road to Ruin to Road to Nowhere', [{ do: 'add', list: 'Road to Nowhere', find: 'The Road to Ruin' }]],
    ['remove Low Tide from Friday Night and add Kite Season to it', [{ do: 'remove', list: 'Friday Night', find: 'Low Tide' }, { do: 'add', find: 'Kite Season' }]],
    ['delete the Rainy Days playlist', [{ do: 'delete', list: 'the Rainy Days playlist' }]],
    ['delete Rainy Days', [{ do: 'delete', list: 'Rainy Days' }]],
    ['rename Road to Nowhere to Going to Town', [{ do: 'rename', list: 'Road to Nowhere', title: 'Going to Town' }]],
    ['sort Rainy Days by rating', [{ do: 'sort', by: 'rating', list: 'Rainy Days' }]],
    ['shuffle Friday Night', [{ do: 'sort', by: 'random', list: 'Friday Night' }]],
    ['keep Friday Night filled with unwatched comedies', [{ do: 'keep', list: 'Friday Night', find: 'unwatched comedies' }]],
    ['fill Friday Night with thrillers', [{ do: 'add', list: 'Friday Night', find: 'thrillers' }]],
  ])('%s', (text, steps) => expect(read(text)).toEqual(steps));

  it('uses the last list for "it", and only when there is one', () => {
    expect(read('sort it oldest first', true)).toEqual([{ do: 'sort', by: 'oldest' }]);
    expect(read('add Night Ferry', true)).toEqual([{ do: 'add', find: 'Night Ferry' }]);
    expect(read('drop Low Tide', true)).toEqual([{ do: 'remove', find: 'Low Tide' }]);
    expect(read('add Night Ferry')).toBeUndefined();
    expect(read('remove Low Tide')).toBeUndefined();
  });
  it.each(['something for tonight', 'create a playlist', 'what is in Friday Night', 'make Friday Night better', 'create a playlist of dramas and tell me a joke then rename'])(
    'does not guess at: %s', (text) => {
      const steps = read(text);
      expect(steps === undefined || steps.every((s) => s.do === 'create')).toBe(true);
    },
  );
  it('takes a number off the front, but not a year or a title', () => {
    expect(takeCount('10 cosy comedies')).toEqual({ find: 'cosy comedies', count: 10 });
    expect(takeCount('five thrillers')).toEqual({ find: 'thrillers', count: 5 });
    expect(takeCount('the top 5 dramas')).toEqual({ find: 'best dramas', count: 5 });
    expect(takeCount('90s comedies')).toEqual({ find: '90s comedies' });
    expect(takeCount('2010 thrillers')).toEqual({ find: '2010 thrillers' });
  });
  it('knows a job from something to watch', () => {
    expect(['create a playlist of dramas', 'please delete the Rainy playlist'].map(isJob)).toEqual([true, true]);
    expect(['play my Friday playlist', 'a film about a stamp collection', 'make me laugh'].map(isJob)).toEqual([false, false, false]);
  });
});
