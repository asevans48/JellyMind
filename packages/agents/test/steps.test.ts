import { describe, expect, it } from 'vitest';
import { bareName, pick } from '../src/channel-names.ts';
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

  it.each([
    ['make a channel like The Office', { like: 'The Office' }],
    ['create a channel from The Middle and Modern Family', { like: 'The Middle and Modern Family' }],
    ['start a channel called Sitcoms with The Office, Parks and Recreation and The Middle', { title: 'Sitcoms', find: 'The Office, Parks and Recreation and The Middle' }],
    ['make a comedy channel', { title: 'Comedy', rules: { genres: ['Comedy'] } }],
    ['make a 90s horror movie channel', { title: '90s horror movie', rules: { genres: ['Horror'], decades: [1990], type: 'Movie' } }],
    ['build a channel of 80s action movies called Popcorn', { title: 'Popcorn', rules: { genres: ['Action'], decades: [1980], type: 'Movie' } }],
    ['make a channel of 80s action movies and call it Popcorn', { title: 'Popcorn', rules: { genres: ['Action'], decades: [1980], type: 'Movie' } }],
    ['make me a channel for animated shows', { title: 'Animated shows', rules: { genres: ['Animation'], type: 'Series' } }],
    ['Could you please make me a TV channel like The Office, please?', { like: 'The Office' }],
    ['Hey, create a sci-fi station', { title: 'Sci-fi', rules: { genres: ['Sci-fi'] } }],
    ['set up a tv station with nothing but westerns', { title: 'Nothing but westerns', rules: { genres: ['Western'] } }],
    ['I want a channel that plays unwatched comedies', { title: 'Unwatched comedies', rules: { genres: ['Comedy'] }, unwatched: true }],
    ['create a comedy channel from the 90s', { title: 'Comedy', rules: { genres: ['Comedy'], decades: [1990] } }],
    ['make a channel called "Tales from the Dark" with horror movies', { title: 'Tales from the Dark', rules: { genres: ['Horror'], type: 'Movie' } }],
    ['make a channel called Tales from the Dark with horror movies', { title: 'Tales from the Dark', rules: { genres: ['Horror'], type: 'Movie' } }],
    ['make a channel with only The Office and The Middle', { find: 'The Office and The Middle', alike: false }],
    ['make a Halloween channel with horror movies', { title: 'Halloween', rules: { genres: ['Horror'], type: 'Movie' } }],
    ['make a channel about friends on a trip', { find: 'friends on a trip' }],
    ['make a channel with The Office, Keep Breathing and The Middle', { find: 'The Office, Keep Breathing and The Middle' }],
    ['make a channel called Popcorn', { title: 'Popcorn' }],
    ['make a channel of comedies from 1994', { find: 'comedies from 1994' }],
    ['make a comedy channel, no animation', { title: 'Comedy', rules: { genres: ['Comedy'] }, notGenres: ['Animation'] }],
    ['make me a comedy channel without animation or westerns', { title: 'Comedy', rules: { genres: ['Comedy'] }, notGenres: ['Animation', 'Western'] }],
    ['make a comedy channel, no animation, from the 90s', { title: 'Comedy', rules: { genres: ['Comedy'], decades: [1990] }, notGenres: ['Animation'] }],
    ['make a channel of comedies but no romance, called Laughs', { title: 'Laughs', rules: { genres: ['Comedy'] }, notGenres: ['Romance'] }],
    ['make a comedy channel, no shows', { title: 'Comedy', rules: { genres: ['Comedy'], type: 'Movie' } }],
    ['make a cosy mystery channel, nothing too dark', { find: 'cosy mystery', avoid: ['dark'] }],
    ['make a channel like Night Ferry, no animation', { like: 'Night Ferry', notGenres: ['Animation'] }],
    ['make a channel with anything but horror', { notGenres: ['Horror'] }],
    // Names with such words in them.
    ['make a channel called No Drama', { title: 'No Drama' }],
    ['make a channel called Life Without War', { title: 'Life Without War' }],
    ['make a channel like Life Without War', { like: 'Life Without War' }],
    ['make a station with nothing but old westerns', { find: 'nothing but old westerns' }],
  ])('a channel: %s', (text, step) => {
    expect(read(text)).toEqual([{ do: 'channel', ...step }]);
    expect(isJob(text)).toBe(true);
  });
  it.each([
    'make a channel no one watches', 'play the comedy channel', 'start the comedy channel', 'put on my comedy channel', 'Channel Zero', 'the weather channel', 'a film about a tv channel', 'make a film about a tv channel',
    'start a channel tunnel documentary', 'make me laugh like that channel', 'shows set in a space station', 'make a space station', 'get a petrol station movie', 'give me the channel',
  ])('not a channel to make: %s', (text) => {
    expect(isJob(text)).toBe(false);
    expect(read(text)?.some((s) => s.do === 'channel') ?? false).toBe(false);
  });
  const CHANNELS = ['Comedy', 'Halloween', 'Tales to Tell', 'Tales from the Dark', 'Weather Channel Nights'].map(bareName);
  const edit = (text: string, { last = false, onList = false } = {}) => readSteps(text, known, onList, { known: (name) => CHANNELS.includes(bareName(name)), last });
  it.each([
    ['rename the comedy channel to Laughs', 'the comedy channel', 'Laughs'],
    ['Please rename my comedy station to Laughs.', 'my comedy station', 'Laughs'],
    ['rename the channel Comedy to Laughs, please', 'the channel Comedy', 'Laughs'],
    ['rename the channel called "Comedy" to "Laughs"', 'the channel called "Comedy', 'Laughs'],
    ['rename the Tales to Tell channel to Stories to Share', 'the Tales to Tell channel', 'Stories to Share'],
    ['rename channel Tales to Tell to Stories', 'channel Tales to Tell', 'Stories'],
    ['call my westerns channel Dusty Trails', 'my westerns channel', 'Dusty Trails'],
    ['call my Weather Channel Nights channel Storms', 'my Weather Channel Nights channel', 'Storms'],
    ['change the name of the Halloween channel to Spooky season', 'the Halloween channel', 'Spooky season'],
    ['change the Halloween channel’s name to Spooky season', 'the Halloween channel', 'Spooky season'],
    ['can you rename the Halloween channel to The Rainy Days channel', 'the Halloween channel', 'The Rainy Days channel'],
    ['rename the comedy channel', 'the comedy channel', undefined],
    ['rename the comedy channel to', 'the comedy channel', undefined],
  ])('a new name for a channel: %s', (text, channel, title) => expect(edit(text)).toEqual([{ do: 'renameChannel', channel, ...(title ? { title } : {}) }]));
  it.each([
    ['delete the comedy channel', 'the comedy channel'], ['remove my Halloween channel', 'my Halloween channel'], ['get rid of my Halloween channel', 'my Halloween channel'],
    ['drop my Halloween channel, please', 'my Halloween channel'], ['could you delete the channel called Comedy?', 'the channel called Comedy'], ['delete comedy channel', 'comedy channel'],
    ['I don\'t want the westerns channel any more', 'the westerns channel'], ['I don’t want the westerns channel anymore', 'the westerns channel'],
    ['I do not need my westerns station', 'my westerns station'], ['delete the Tales from the Dark channel', 'the Tales from the Dark channel'],
  ])('an end to a channel: %s', (text, channel) => expect(edit(text)).toEqual([{ do: 'deleteChannel', channel }]));
  it.each(['delete all my channels', 'remove all of my channels', 'delete every channel', 'get rid of my channels', 'I don’t want my channels any more', 'delete all TV channels'])(
    'every channel: %s', (text) => expect(edit(text)).toEqual([{ do: 'deleteChannel', all: true }]));
  it('takes several at a time', () => {
    const two = [{ do: 'deleteChannel', channel: 'the comedy channel' }, { do: 'deleteChannel', channel: 'the Halloween channel' }];
    expect(edit('delete the comedy channel and the Halloween channel')).toEqual(two);
    expect(edit('delete the comedy channel and delete the Halloween channel')).toEqual(two);
    expect(edit('delete the comedy and Halloween channels')).toEqual([{ do: 'deleteChannel', channel: 'the comedy' }, { do: 'deleteChannel', channel: 'Halloween channels' }]);
    expect(edit('delete the comedy channel and change the name of the Halloween channel to Boo')).toEqual([two[0], { do: 'renameChannel', channel: 'the Halloween channel', title: 'Boo' }]);
  });
  it('knows "it" for a channel only right after one', () => {
    expect(edit('rename it to Laughs', { last: true })).toEqual([{ do: 'renameChannel', title: 'Laughs' }]);
    expect(edit('call it Channel of Dust', { last: true })).toEqual([{ do: 'renameChannel', title: 'Channel of Dust' }]);
    expect(edit('call this channel Dust', { last: true })).toEqual([{ do: 'renameChannel', channel: 'this channel', title: 'Dust' }]);
    expect(edit('delete it', { last: true })).toEqual([{ do: 'deleteChannel' }]);
    expect(edit('delete the playlist', { last: true })).toEqual([{ do: 'delete' }]);
    expect(edit('delete it', { onList: true })).toEqual([{ do: 'delete' }]);
    expect(edit('call it Orbit', { onList: true })).toEqual([{ do: 'rename', title: 'Orbit' }]);
    expect(edit('rename the comedy channel to Laughs and delete it')).toEqual([{ do: 'renameChannel', channel: 'the comedy channel', title: 'Laughs' }, { do: 'deleteChannel' }]);
    expect(edit('sort Rainy Days by rating and rename it to Wet', { last: true })).toEqual([{ do: 'sort', by: 'rating', list: 'Rainy Days' }, { do: 'rename', title: 'Wet' }]);
  });
  it('leaves lists and titles alone that have such a word in them', () => {
    const lists = ['Space Station', 'Channel Surfing'].map(plain);
    const on = (text: string, onList = false) => readSteps(text, (n) => lists.includes(plain(listName(n))), onList, { known: (n) => CHANNELS.includes(bareName(n)), last: false });
    expect(on('delete Space Station')).toEqual([{ do: 'delete', list: 'Space Station' }]);
    expect(on('rename Channel Surfing to Waves')).toEqual([{ do: 'rename', list: 'Channel Surfing', title: 'Waves' }]);
    expect(on('rename Space Station to The Comedy Channel')).toEqual([{ do: 'rename', list: 'Space Station', title: 'The Comedy Channel' }]);
    expect(on('delete the comedy channel playlist')).toEqual([{ do: 'delete', list: 'the comedy channel playlist' }]);
    expect(on('remove Petrol Station', true)).toEqual([{ do: 'remove', find: 'Petrol Station' }]);
    expect(on('remove Station Seven from Space Station')).toEqual([{ do: 'remove', list: 'Space Station', find: 'Station Seven' }]);
    // Taking a title off a channel is not deleting the channel.
    expect(on('remove Low Tide from the comedy channel')).toEqual([{ do: 'takeOffChannel', channel: 'the comedy channel', find: 'Low Tide' }]);
    expect(on('add Low Tide to Space Station')).toEqual([{ do: 'add', list: 'Space Station', find: 'Low Tide' }]);
    expect(on('remove Low Tide from the comedy channel playlist')).toEqual([{ do: 'remove', list: 'the comedy channel playlist', find: 'Low Tide' }]);
    expect(on('add Low Tide to Rainy Days')).toEqual([{ do: 'add', list: 'Rainy Days', find: 'Low Tide' }]);
    expect(on('I don’t want to watch the comedy channel')).toBeUndefined();
  });
  it.each([
    ['take Low Tide off the comedy channel', 'Low Tide', 'the comedy channel'], ['remove Low Tide from the channel Comedy', 'Low Tide', 'the channel Comedy'],
    ['take Low Tide off Comedy', 'Low Tide', 'Comedy'], ['take off Low Tide from the comedy channel', 'Low Tide', 'the comedy channel'],
    ['could you please take Low Tide off of my comedy channel?', 'Low Tide', 'my comedy channel'], ['get Low Tide off the comedy channel', 'Low Tide', 'the comedy channel'],
    ['keep Low Tide off the comedy channel', 'Low Tide', 'the comedy channel'], ['leave Low Tide out of the comedy channel', 'Low Tide', 'the comedy channel'],
    ['don’t play Low Tide on the comedy channel any more', 'Low Tide', 'the comedy channel'], ['stop playing Low Tide on Comedy', 'Low Tide', 'Comedy'],
    ['I don’t want Low Tide on the comedy channel', 'Low Tide', 'the comedy channel'], ['no more Low Tide on the comedy channel', 'Low Tide', 'the comedy channel'],
    ['take Out from Under off the comedy channel', 'Out from Under', 'the comedy channel'], ['take Lost in Fog off Tales from the Dark', 'Lost in Fog', 'Tales from the Dark'],
    ['take Low Tide and Night Ferry off the comedy channel', 'Low Tide and Night Ferry', 'the comedy channel'], ['take "Low Tide" off my westerns channel', 'Low Tide', 'my westerns channel'],
  ])('a title that should be off a channel: %s', (text, find, channel) => expect(edit(text)).toEqual([{ do: 'takeOffChannel', channel, find }]));
  it.each([
    ['put Low Tide back on the comedy channel', 'Low Tide', 'the comedy channel'], ['put Low Tide back on Comedy', 'Low Tide', 'Comedy'], ['add Low Tide to the comedy channel', 'Low Tide', 'the comedy channel'],
    ['add Low Tide back to the channel Comedy', 'Low Tide', 'the channel Comedy'], ['bring Low Tide back to the comedy channel', 'Low Tide', 'the comedy channel'],
    ['let Low Tide back on the comedy channel', 'Low Tide', 'the comedy channel'], ['play Low Tide on the comedy channel again', 'Low Tide', 'the comedy channel'],
    ['allow Low Tide on the comedy channel again', 'Low Tide', 'the comedy channel'],
  ])('a title that may be on a channel again: %s', (text, find, channel) => expect(edit(text)).toEqual([{ do: 'putBackOnChannel', channel, find }]));
  it('takes a title off the channel that was talked about last', () => {
    expect(edit('take Low Tide off', { last: true })).toEqual([{ do: 'takeOffChannel', find: 'Low Tide' }]);
    expect(edit('take Low Tide off it', { last: true })).toEqual([{ do: 'takeOffChannel', find: 'Low Tide' }]);
    expect(edit('remove Low Tide', { last: true })).toEqual([{ do: 'takeOffChannel', find: 'Low Tide' }]);
    expect(edit('put Low Tide back', { last: true })).toEqual([{ do: 'putBackOnChannel', find: 'Low Tide' }]);
    expect(edit('remove Low Tide', { onList: true })).toEqual([{ do: 'remove', find: 'Low Tide' }]);
    expect(edit('take Low Tide off the comedy channel and rename it to Laughs')).toEqual([{ do: 'takeOffChannel', channel: 'the comedy channel', find: 'Low Tide' }, { do: 'renameChannel', title: 'Laughs' }]);
    expect(edit('take Low Tide off the comedy channel and put Night Ferry back on the Halloween channel')).toEqual([
      { do: 'takeOffChannel', channel: 'the comedy channel', find: 'Low Tide' }, { do: 'putBackOnChannel', channel: 'the Halloween channel', find: 'Night Ferry' },
    ]);
  });
  it('sends a change to a channel to the console, and nothing that may be a title', () => {
    for (const text of ['delete my comedy channel', 'rename the comedy channel to Laughs', 'call my westerns channel Dusty Trails', 'delete all my channels', 'I don’t want the westerns channel any more', 'drop my crime station', 'take Low Tide off the comedy channel', 'put Low Tide back on my westerns channel', 'don’t play Low Tide on the comedy channel']) {
      expect([text, isJob(text)]).toEqual([text, true]);
    }
    for (const text of ['Drop Station Seven', 'remove the last station', 'Call the Midnight Station', 'a channel I don’t want', 'I don’t want to watch the news channel', 'delete the channel', 'call it Channel Zero', 'take me to the comedy channel', 'something to put on tonight', 'keep off the grass']) {
      expect([text, isJob(text)]).toEqual([text, false]);
    }
  });
  it('takes an answer for one of the choices only when it fits one', () => {
    const among = [{ id: 'a', title: 'Comedy Nights', kind: 'channel' }, { id: 'b', title: 'Comedy Classics', kind: 'channel', shared: true }, { id: 'c', title: 'Laughs', kind: 'playlist' }] as const;
    const answer = (text: string) => pick(text, among)?.id;
    expect(['comedy nights', 'the classics one', 'the Comedy Nights channel', 'the playlist', 'I mean the nights channel', 'the shared one', 'the second one'].map(answer)).toEqual(['a', 'b', 'a', 'c', 'a', 'b', 'b']);
    expect(['comedy', 'the channel', 'delete the comedy nights channel', 'make a channel like Laughs', 'yes', ''].map(answer)).toEqual(Array(6).fill(undefined));
  });
  it('asks what a channel should play when nothing is said about it', () => {
    expect(read('make a channel')).toBeUndefined();
    expect(isJob('make a channel please')).toBe(true);
  });
  it('leaves whatever names a playlist or collection to the lists', () => {
    expect(read('create a playlist called Channel Surfing with comedies')).toEqual([{ do: 'create', kind: 'playlist', title: 'Channel Surfing', find: 'comedies' }]);
    expect(read('make a playlist of space station movies')).toEqual([{ do: 'create', kind: 'playlist', title: 'Space station movies', find: 'space station movies' }]);
    expect(read('make a tv channel playlist')).toEqual([{ do: 'create', kind: 'playlist', title: 'Tv channel', find: 'tv channel' }]);
    expect(read('make a list of channel island films')).toEqual([{ do: 'create', kind: 'playlist', title: 'Channel island films', find: 'channel island films' }]);
    expect(read('make a comedy channel and add Night Ferry to Rainy Days')).toEqual([{ do: 'channel', title: 'Comedy', rules: { genres: ['Comedy'] } }, { do: 'add', list: 'Rainy Days', find: 'Night Ferry' }]);
  });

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
