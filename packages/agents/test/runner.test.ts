import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Draft, plain, Refusal, Runner, type ChannelState, type Desk, type Entry, type ListChange, type ListState, type World } from '../src/index.ts';

const T = (title: string): Entry => ({ id: plain(title).replaceAll(' ', '-'), title });
const COMEDIES = ['Spare Keys', 'Corner Bakery', 'Late Shift'].map(T);
const LIBRARY = [...COMEDIES, ...['Night Ferry', 'Low Tide', 'Kite Season'].map(T)];

let lists: ListState[];
let saved: Desk;
let readOnly: boolean;
let comedies: Entry[];
let replies: unknown[] | undefined;
let asked: string[];
let applied: ListChange[];
let failing: boolean;
let madeChannels: string[];
let stations: ChannelState[];
/** What plays on every channel, and what was taken off it. */
let playing: Entry[];
let off: Map<string, string[]>;

const list = (id: string, title: string, items: Entry[], more: Partial<ListState> = {}): ListState => ({ id, kind: 'playlist', title, items, smart: false, local: true, ...more });
const world: World = {
  lists: () => lists,
  rules: () => ({ readOnly, collections: true }),
  find: async (text, { within }) => {
    const all = /comed/.test(text) ? comedies : /cosy|sea/.test(text) ? LIBRARY : [];
    return { entries: all.filter((e) => !within || within.includes(e.id)), certain: /comed/.test(text) };
  },
  named: async (names) => {
    const found = names.map((n) => LIBRARY.find((e) => plain(e.title) === plain(n)));
    return { entries: found.filter((e) => e !== undefined), missing: names.filter((_, i) => !found[i]) };
  },
  suit: async (entries) => entries,
  sort: (ids) => ids.toSorted(),
  apply: async (c) => {
    if (failing) throw new Error('no');
    applied.push(c);
    if (c.deleted) lists = lists.filter((l) => l.id !== c.id);
    else if (c.created) lists = [...lists, list(`made-${applied.length}`, c.title, c.added, { kind: c.kind, local: c.local })];
    else {
      const d = new Draft(lists, { readOnly: false, collections: true }, [c]);
      lists = d.all();
    }
    return c.created ? `made-${applied.length}` : c.id;
  },
  channel: async (step, loose) => {
    const names = step.titles ?? (step.like ?? step.find)?.split(/, | and /) ?? [];
    const seeds = LIBRARY.filter((e) => names.some((n) => plain(n) === plain(e.title)));
    const missing = names.filter((n) => !seeds.some((e) => plain(n) === plain(e.title)));
    if (!seeds.length && !step.rules && !loose) throw new Refusal(`Nothing in your library is called “${names.join()}”`);
    if (!seeds.length && !step.rules) seeds.push(T('Low Tide'));
    return {
      plan: { title: step.title ?? `More like ${seeds[0]?.title}`, seeds, alike: step.alike ?? true, total: 5, first: seeds, ...(step.rules ? { rules: step.rules } : {}), ...(step.notGenres ? { notGenres: step.notGenres } : {}) },
      notes: missing.map((n) => `Not in your library: ${n}`),
    };
  },
  makeChannel: async (plan) => {
    if (failing) throw new Error('no');
    madeChannels.push(plan.title);
    return `channel-${madeChannels.length}`;
  },
  channels: () => stations,
  automatic: async () => ['Now watching', 'More like Kite Season'],
  onChannel: async (which) => {
    const without = typeof which === 'string' ? (off.get(which) ?? []) : (which.without ?? []).map((e) => e.id);
    return { on: playing.filter((e) => !without.includes(e.id)), off: playing.filter((e) => without.includes(e.id)), starts: ['kite-season'] };
  },
  slip: (name, among) => among.find((e) => plain(e.title).slice(0, 5) === plain(name).slice(0, 5)),
  applyChannel: async ({ id, title, off: taken = [], back = [], deleted }) => {
    if (failing) throw new Error('no');
    const was = stations.find((s) => s.id === id);
    if (!was && !deleted) throw new Refusal('That channel is not there any more');
    stations = deleted ? stations.filter((s) => s !== was) : stations.map((s) => (s === was ? { ...s, title } : s));
    off.set(id, [...(off.get(id) ?? []), ...taken.map((e) => e.id)].filter((x) => !back.some((e) => e.id === x)));
    return deleted ? was : undefined;
  },
  restoreChannel: async (was) => void (stations = [...stations, was as ChannelState]),
  offer: async () => ({ genres: ['Comedy'], titles: LIBRARY.map((e) => e.title) }),
  llm: () => replies && {
    chatJson: async ({ user, schema }) => {
      asked.push(user);
      return schema.parse(replies?.shift() ?? { say: 'Which one?', steps: [] });
    },
  },
  ready: () => true,
  save: (desk) => (saved = structuredClone(desk)),
  changed: () => {},
  explain: () => 'The server could not be reached',
};
const step = (x: object) => ({ kind: null, list: null, title: null, find: null, titles: [], by: null, rules: null, notGenres: [], ...x });

beforeEach(() => {
  lists = [
    list('local', 'Rainy Days', [T('Night Ferry'), T('Low Tide')]), list('server', 'On the server', [T('Late Shift')], { local: false }),
    list('smart', 'Rules', [T('Low Tide')], { smart: true, local: false }), list('box', 'Harbours', [T('Low Tide')], { kind: 'collection', local: false }),
  ];
  [readOnly, comedies, replies, asked, applied, failing, madeChannels] = [true, COMEDIES, undefined, [], [], false, []];
  stations = [];
  playing = [...LIBRARY];
  off = new Map();
  vi.useRealTimers();
});
async function run(text: string, runner = new Runner(world)) {
  const id = runner.start(text);
  await runner.idle();
  const task = () => runner.view().tasks.find((t) => t.id === id);
  return { runner, id, task };
}

describe('tasks', () => {
  it('changes nothing until it is approved, then exactly what was shown', async () => {
    const { runner, id, task } = await run('create a playlist called Laughs with comedies and add Kite Season to it');
    expect(task()).toMatchObject({ state: 'waiting', changes: [{ created: true, title: 'Laughs', local: true, total: 4 }] });
    expect(applied).toEqual([]);
    runner.approve(id);
    await runner.idle();
    expect(task()).toMatchObject({ state: 'done', changes: [{ done: true, id: 'made-1' }], last: 'made-1' });
    expect(lists.at(-1)?.items.map((e) => e.title)).toEqual(['Spare Keys', 'Corner Bakery', 'Late Shift', 'Kite Season']);
  });
  it('takes corrections before and after approval', async () => {
    const { runner, id, task } = await run('create a playlist called Laughs with comedies');
    runner.reply(id, 'drop Late Shift and call it Smiles');
    await runner.idle();
    expect(task()?.changes).toMatchObject([{ created: true, title: 'Smiles', total: 2 }]);
    runner.approve(id);
    await runner.idle();
    runner.reply(id, 'add Night Ferry');
    await runner.idle();
    expect(task()).toMatchObject({ state: 'waiting', changes: [{ id: 'made-1', added: [{ title: 'Night Ferry' }] }] });
  });
  it.each([
    ['add Night Ferry to On the server', 'read-only mode is on'], ['delete Rules', 'filled by rules'], ['add Night Ferry to Nothing', 'no playlist or collection called'],
    ['create a playlist of westerns', 'Nothing in your library fits'], ['create a playlist called Rainy Days with comedies', 'There already is'], ['tell me a story', 'That was not clear'],
    ['remove the cosy ones from Rainy Days', 'not clear which titles'],
  ])('says why it cannot: %s', async (text, why) => {
    const { task } = await run(text);
    expect(task()).toMatchObject({ state: 'failed', changes: [] });
    expect(task()?.log.at(-1)?.text).toContain(why);
  });
  it('never deletes or renames a collection on the server', async () => {
    readOnly = false;
    for (const text of ['delete Harbours', 'rename Harbours to Ports', 'sort Harbours by title']) expect((await run(text)).task()?.state).toBe('failed');
    expect((await run('add Night Ferry to Harbours')).task()?.state).toBe('waiting');
  });
  it('keeps what was not saved, to try again', async () => {
    const { runner, id, task } = await run('add comedies to Rainy Days');
    failing = true;
    runner.approve(id);
    await runner.idle();
    expect(task()).toMatchObject({ state: 'waiting', log: expect.arrayContaining([{ who: 'problem', text: 'The server could not be reached' }]) as unknown });
    failing = false;
    runner.approve(id);
    await runner.idle();
    expect(task()?.state).toBe('done');
    expect(lists[0]?.items).toHaveLength(5);
  });
  it('works from the lists as they are when it is approved', async () => {
    const { runner, id } = await run('add comedies to Rainy Days');
    lists[0]?.items.push(T('Spare Keys'), T('Kite Season'));
    runner.approve(id);
    await runner.idle();
    expect(applied[0]?.added.map((e) => e.title)).toEqual(['Corner Bakery', 'Late Shift']);
    expect(lists[0]?.items).toHaveLength(6);
  });
  it('marks what was cut off by closing the app', () => {
    const cut = { id: 'x', text: 't', state: 'working' as const, at: 1, log: [], changes: [], steps: [], made: [] };
    expect(new Runner(world, { tasks: [cut], agents: [] }).view().tasks[0]?.state).toBe('stopped');
  });
});

describe('with a language model', () => {
  it('is asked only when the plain reading falls short', async () => {
    replies = [{ say: 'Making it', steps: [step({ do: 'create', title: 'Family evening', titles: ['Kite Season', 'Spare Keys'] })] }];
    await run('add Night Ferry to Rainy Days');
    expect(asked).toEqual([]);
    const { task } = await run('the kids are over on Friday, sort something out with Kite Season and Spare Keys');
    expect(task()).toMatchObject({ state: 'waiting', changes: [{ created: true, title: 'Family evening', total: 2 }] });
  });
  it('hears what went wrong, and gets another go', async () => {
    replies = [{ say: '', steps: [step({ do: 'add', list: 'Rainy', find: 'westerns' })] }, { say: '', steps: [step({ do: 'add', list: 'Rainy Days', find: 'comedies' })] }];
    const { task } = await run('more for the rain please');
    expect(asked[1]).toContain('Nothing in your library fits');
    expect(task()).toMatchObject({ state: 'waiting', changes: [{ id: 'local', total: 5 }] });
  });
  it('may ask a question, and the answer goes on with the same task', async () => {
    replies = [{ say: 'Which list do you mean?', steps: [] }, { say: '', steps: [step({ do: 'sort', list: 'Rainy Days', by: 'title' })] }];
    const { runner, id, task } = await run('tidy up');
    expect(task()).toMatchObject({ state: 'done', changes: [] });
    runner.reply(id, 'the rainy one');
    await runner.idle();
    expect(asked[1]).toContain('Which list do you mean?');
    expect(task()?.state).toBe('waiting');
  });
  it('cannot get past the rules', async () => {
    replies = Array.from({ length: 3 }, () => ({ say: '', steps: [step({ do: 'delete', list: 'On the server' })] }));
    const { task } = await run('get the server cleaned');
    expect(task()).toMatchObject({ state: 'failed', changes: [] });
    expect(asked).toHaveLength(3);
  });
});

describe('channels', () => {
  const approve = async ({ runner, id }: Awaited<ReturnType<typeof run>>) => {
    runner.approve(id);
    await runner.idle();
  };
  it('shows one before it is made, makes it when approved, and touches no list', async () => {
    const t = await run('make a channel like Night Ferry');
    expect(t.task()).toMatchObject({ state: 'waiting', changes: [], channels: [{ title: 'More like Night Ferry', seeds: [{ title: 'Night Ferry' }], total: 5 }] });
    expect(madeChannels).toEqual([]);
    await approve(t);
    expect(madeChannels).toEqual(['More like Night Ferry']);
    expect(t.task()).toMatchObject({ state: 'done', channels: [{ id: 'channel-1', done: true }], log: expect.arrayContaining([{ who: 'said', text: '“More like Night Ferry” is on your Channels page' }]) as unknown });
    expect(applied).toEqual([]);
    // It refills itself, so there is nothing to do again.
    expect(t.task()?.steps).toEqual([]);
    expect(() => t.runner.addAgent(t.id, { when: 'daily', auto: false })).toThrow('Only a finished task');
  });
  it('makes nothing when it is turned down', async () => {
    const t = await run('make a comedy channel');
    t.runner.discard(t.id);
    await approve(t);
    expect(t.task()?.state).toBe('discarded');
    expect(madeChannels).toEqual([]);
  });
  it('takes another name before it is made, and says what was left out', async () => {
    const t = await run('make a channel from Night Ferry and Zebra Crossing');
    expect(t.task()?.log).toContainEqual({ who: 'said', text: 'Not in your library: Zebra Crossing' });
    t.runner.reply(t.id, 'call it Harbour TV');
    await t.runner.idle();
    expect(t.task()).toMatchObject({ state: 'waiting', channels: [{ title: 'Harbour TV' }] });
    await approve(t);
    expect(madeChannels).toEqual(['Harbour TV']);
  });
  it('is kept to try again when it could not be made, beside what was', async () => {
    const t = await run('make a comedy channel and add comedies to Rainy Days');
    expect(t.task()).toMatchObject({ state: 'waiting', changes: [{ id: 'local' }], channels: [{ title: 'Comedy' }] });
    failing = true;
    await approve(t);
    expect(t.task()?.state).toBe('waiting');
    failing = false;
    await approve(t);
    expect(t.task()?.state).toBe('done');
    expect([madeChannels, applied.length]).toEqual([['Comedy'], 1]);
    // An agent of it does the list alone.
    t.runner.addAgent(t.id, { when: 'daily', auto: false });
    expect(t.runner.view().agents[0]?.steps).toEqual([{ do: 'add', list: 'Rainy Days', find: 'comedies' }]);
  });
  it('says how to ask when it cannot be read', async () => {
    const { task } = await run('make a channel');
    expect(task()).toMatchObject({ state: 'failed' });
    expect(task()?.log.at(-1)?.text).toContain('make a 90s comedy channel');
  });
  it('asks a language model only about words that are no title, with names and genres of the library', async () => {
    replies = [{ say: '', steps: [step({ do: 'channel', title: 'Harbour nights', titles: ['Night Ferry', 'Zebra Crossing'] })] }];
    await run('make a comedy channel');
    expect(asked).toEqual([]);
    const { task } = await run('make a channel for a foggy evening');
    expect(JSON.parse(asked[0] ?? '')).toMatchObject({ libraryGenres: ['Comedy'], libraryTitles: expect.arrayContaining(['Night Ferry']) as unknown });
    expect(task()).toMatchObject({ state: 'waiting', channels: [{ title: 'Harbour nights', seeds: [{ title: 'Night Ferry' }] }] });
    expect(task()?.log).toContainEqual({ who: 'said', text: 'Not in your library: Zebra Crossing' });
  });
  it('takes rules from the model, with decades put right', async () => {
    const rules = { type: 'Movie', genres: ['Comedy'], anyGenre: false, decades: [1994, 1990, 12], unwatched: false };
    replies = [{ say: '', steps: [step({ do: 'channel', title: 'Nineties', rules })] }];
    const { task } = await run('some kind of station with the stuff I grew up with');
    expect(task()?.channels).toMatchObject([{ title: 'Nineties', rules: { type: 'Movie', genres: ['Comedy'], decades: [1990] } }]);
  });
  it('takes what to leave out from the model', async () => {
    replies = [{ say: '', steps: [step({ do: 'channel', title: 'Nineties', rules: { type: null, genres: ['Comedy'], anyGenre: false, decades: [], unwatched: false }, notGenres: ['Animation'] })] }];
    const { task } = await run('a station of laughs, and spare me the cartoons');
    expect(task()?.channels).toMatchObject([{ rules: { genres: ['Comedy'] }, notGenres: ['Animation'] }]);
  });
  it('does what it can alone when the model is of no help', async () => {
    replies = Array.from({ length: 3 }, () => ({ say: '', steps: [step({ do: 'add', list: 'Nothing', find: 'comedies' })] }));
    const { task } = await run('make a channel for a foggy evening');
    expect(task()).toMatchObject({ state: 'waiting', channels: [{ seeds: [{ title: 'Low Tide' }] }] });
  });
});

describe('channels that are there', () => {
  const channel = (title: string, more: Partial<ChannelState> = {}): ChannelState => ({ id: plain(title), title, shared: false, locked: false, ...more });
  const approve = async ({ runner, id }: Awaited<ReturnType<typeof run>>) => {
    runner.approve(id);
    await runner.idle();
  };
  const reply = async ({ runner, id }: Awaited<ReturnType<typeof run>>, text: string) => {
    runner.reply(id, text);
    await runner.idle();
  };
  const now = () => stations.map((s) => s.title);
  const lastSaid = (t: Awaited<ReturnType<typeof run>>) => t.task()?.log.at(-1)?.text;
  beforeEach(() => {
    stations = [channel('Comedy'), channel('Old Westerns'), channel('Café Noir'), channel('Crime Nights'), channel('Crime Classics'), channel('Family', { shared: true, locked: true }), channel('Everyone', { shared: true })];
  });

  it('renames one after showing both names', async () => {
    const t = await run('rename the comedy channel to Laughs');
    expect(t.task()).toMatchObject({ state: 'waiting', changes: [], edits: [{ id: 'comedy', title: 'Laughs', renamedFrom: 'Comedy' }] });
    expect(now()).toContain('Comedy');
    await approve(t);
    expect(now()).toContain('Laughs');
    expect(t.task()?.state).toBe('done');
    expect(lastSaid(t)).toBe('“Comedy” is now called “Laughs”');
    // Nothing for an agent to do again.
    expect(() => t.runner.addAgent(t.id, { when: 'daily', auto: true })).toThrow('Only a finished task');
  });
  it('deletes one after showing it, and brings it back', async () => {
    const t = await run('I don’t want the westerns channel any more');
    expect(t.task()).toMatchObject({ state: 'waiting', edits: [{ title: 'Old Westerns', deleted: true }] });
    expect(now()).toContain('Old Westerns');
    await approve(t);
    expect(now()).not.toContain('Old Westerns');
    expect(lastSaid(t)).toBe('“Old Westerns” was deleted');
    await t.runner.undo(t.id);
    expect(now()).toContain('Old Westerns');
    expect(t.task()?.edits).toMatchObject([{ undone: true }]);
    await t.runner.undo(t.id);
    expect(now().filter((x) => x === 'Old Westerns')).toHaveLength(1);
  });
  it('changes nothing when it is turned down', async () => {
    const t = await run('delete the comedy channel');
    t.runner.discard(t.id);
    await approve(t);
    expect(now()).toContain('Comedy');
  });
  it.each([
    ['delete my cafe noir station', 'Café Noir'], ['delete the channel called "Comedy"', 'Comedy'], ['delete the western channel', 'Old Westerns'], ['delete the crime classics channel', 'Crime Classics'], ['delete the comedies channel', 'Comedy'],
  ])('finds the one that is meant: %s', async (text, title) => expect((await run(text)).task()?.edits).toMatchObject([{ title, deleted: true }]));
  it('asks when more than one fits, and goes on with the answer', async () => {
    const t = await run('delete the crime channel and rename the comedy channel to Laughs');
    expect(t.task()).toMatchObject({ state: 'done', changes: [] });
    expect(t.task()?.edits ?? []).toEqual([]);
    expect(lastSaid(t)).toBe('Which one do you mean: “Crime Nights” or “Crime Classics”?');
    await reply(t, 'the one with the trench coats');
    expect(lastSaid(t)).toContain('Which one do you mean');
    await reply(t, 'nights');
    expect(t.task()).toMatchObject({ state: 'waiting', edits: [{ title: 'Crime Nights', deleted: true }, { title: 'Laughs', renamedFrom: 'Comedy' }] });
  });
  it('does not choose between two of one name', async () => {
    stations = [channel('Comedy'), channel('Comedy', { id: 'other' })];
    const t = await run('delete the comedy channel');
    expect(t.task()).toMatchObject({ state: 'failed' });
    expect(lastSaid(t)).toContain('You have 2 channels called “Comedy”');
    stations = [channel('Comedy'), channel('Comedy', { id: 'other', shared: true })];
    const u = await run('delete the comedy channel');
    expect(lastSaid(u)).toBe('Which one do you mean: “Comedy” or “Comedy”, which is for everyone?');
    await reply(u, 'the shared one');
    expect(u.task()?.edits).toMatchObject([{ id: 'other', deleted: true }]);
  });
  it.each([
    ['delete the gardening channel', 'There is no channel called “gardening”. You have “Comedy”'],
    ['rename the family channel to Ours', 'Only whoever made it, or an administrator, can change it'], ['delete the family channel', 'Only whoever made it, or an administrator, can change it'],
    ['delete the now watching channel', '“Now watching” is made for you'], ['rename the More like Kite Season channel to Kites', 'cannot be renamed or deleted'],
    ['rename the comedy channel', 'Say what “Comedy” should be called'], ['rename the comedy channel to ""', 'Say what “Comedy” should be called'],
    [`rename the comedy channel to ${'x'.repeat(101)}`, 'at most 100 characters'], ['delete Comedy', '“Comedy” is a channel. Say “the channel Comedy”'], ['rename Comedy to Laughs', '“Comedy” is a channel'],
    ['improve the comedy channel', 'That was not clear. Try “rename the … channel to …”'],
  ])('refuses in plain words: %s', async (text, why) => {
    const { task } = await run(text);
    expect(task()).toMatchObject({ state: 'failed', changes: [] });
    expect(task()?.edits ?? []).toEqual([]);
    expect(task()?.log.at(-1)?.text).toContain(why);
  });
  it('says so when there are none', async () => {
    stations = [];
    expect(lastSaid(await run('delete the gardening channel'))).toBe('There is no channel called “gardening”. You have no channels of your own yet');
    expect(lastSaid(await run('delete all my channels'))).toBe('You have no channels of your own to delete');
  });
  it('allows a name that is taken, as the editor does, and says so first', async () => {
    const t = await run('rename the comedy channel to café noir');
    expect(t.task()).toMatchObject({ state: 'waiting', edits: [{ title: 'café noir' }] });
    expect(t.task()?.log).toContainEqual({ who: 'said', text: 'There already is a channel called “café noir”, so there would be two' });
  });
  it('deletes all of the viewer’s own, by name, and leaves those for everyone', async () => {
    const t = await run('delete all my channels');
    expect(t.task()?.edits?.map((e) => e.title)).toEqual(['Comedy', 'Old Westerns', 'Café Noir', 'Crime Nights', 'Crime Classics']);
    expect(t.task()?.log.map((l) => l.text).join()).toContain('Left alone, because they are for everyone: “Family” and “Everyone”');
    expect(now()).toHaveLength(7);
    await approve(t);
    expect(now()).toEqual(['Family', 'Everyone']);
    await t.runner.undo(t.id);
    expect(now()).toHaveLength(7);
  });
  it('knows "it" within a task, for one channel or one list at a time', async () => {
    const t = await run('rename the comedy channel to Laughs');
    await reply(t, 'call it Giggles');
    expect(t.task()?.edits).toMatchObject([{ title: 'Giggles', renamedFrom: 'Comedy' }]);
    await approve(t);
    await reply(t, 'delete it');
    expect(t.task()?.edits).toMatchObject([{ title: 'Giggles', deleted: true }]);
    await reply(t, 'add Kite Season to Rainy Days');
    await reply(t, 'call it Wet');
    expect(t.task()?.changes).toMatchObject([{ id: 'local', title: 'Wet' }]);
    const fresh = await run('delete it');
    expect(fresh.task()?.state).toBe('failed');
    expect(lastSaid(await run('delete the channel'))).toContain('Which one do you mean: “Comedy”'.replace('Comedy', 'Giggles'));
  });
  it('goes on with a channel that was just made, or is about to be', async () => {
    const t = await run('make a comedy channel called Popcorn');
    await reply(t, 'delete it');
    expect(t.task()).toMatchObject({ state: 'done', channels: [] });
    const u = await run('make a channel like Night Ferry');
    await approve(u);
    stations = [...stations, channel('More like Night Ferry', { id: 'channel-1' })];
    await reply(u, 'call it Harbour TV');
    expect(u.task()?.edits).toMatchObject([{ id: 'channel-1', title: 'Harbour TV', renamedFrom: 'More like Night Ferry' }]);
  });
  it('asks when a list and a channel share the name, unless it was said which', async () => {
    lists = [...lists, list('laughs', 'Comedy', COMEDIES)];
    const t = await run('delete Comedy');
    expect(lastSaid(t)).toBe('Which one do you mean: the playlist “Comedy” or the channel “Comedy”?');
    await reply(t, 'the channel');
    expect(t.task()).toMatchObject({ changes: [], edits: [{ title: 'Comedy', deleted: true }] });
    const u = await run('rename Comedy to Laughs');
    await reply(u, 'the playlist');
    expect(u.task()).toMatchObject({ changes: [{ id: 'laughs', title: 'Laughs' }] });
    expect(u.task()?.edits ?? []).toEqual([]);
    expect((await run('delete the Comedy playlist')).task()?.changes).toMatchObject([{ id: 'laughs', deleted: true }]);
    expect((await run('delete the Comedy channel')).task()).toMatchObject({ changes: [], edits: [{ title: 'Comedy' }] });
  });
  it('takes a list that is called a channel for a list', async () => {
    lists = [...lists, list('tv', 'The Shopping Channel', COMEDIES)];
    expect((await run('delete the shopping channel')).task()).toMatchObject({ changes: [{ id: 'tv', deleted: true }] });
  });
  it('is kept to try again when it could not be saved, and notices what is gone meanwhile', async () => {
    const t = await run('rename the comedy channel to Laughs');
    failing = true;
    await approve(t);
    expect(t.task()?.state).toBe('waiting');
    failing = false;
    stations = stations.filter((s) => s.id !== 'comedy');
    await approve(t);
    expect(lastSaid(t)).toBe('That channel is not there any more');
  });

  it('takes a title off one after showing it, and puts it back', async () => {
    const t = await run('take Low Tide off the comedy channel');
    expect(t.task()).toMatchObject({ state: 'waiting', changes: [], edits: [{ id: 'comedy', title: 'Comedy', off: [{ title: 'Low Tide' }] }] });
    expect(off.size).toBe(0);
    await approve(t);
    expect(off.get('comedy')).toEqual(['low-tide']);
    expect(lastSaid(t)).toBe('“Low Tide” will not be on “Comedy”');
    await reply(t, 'put it back');
    expect(t.task()?.edits?.at(-1)).toMatchObject({ back: [{ title: 'Low Tide' }] });
    await approve(t);
    expect(off.get('comedy')).toEqual([]);
    expect(lastSaid(t)).toBe('“Low Tide” can be on “Comedy” again');
  });
  it('makes one change of all that is asked of a channel, and none of what is taken back', async () => {
    const t = await run('take Low Tide and Night Ferry off the comedy channel');
    await reply(t, 'rename it to Laughs');
    expect(t.task()?.edits).toMatchObject([{ title: 'Laughs', renamedFrom: 'Comedy', off: [{ title: 'Low Tide' }, { title: 'Night Ferry' }] }]);
    await reply(t, 'put Night Ferry back');
    await reply(t, 'rename it to Comedy');
    expect(t.task()?.edits).toEqual([{ id: 'comedy', title: 'Comedy', shared: false, off: [{ id: 'low-tide', title: 'Low Tide' }] }]);
    await reply(t, 'put Low Tide back');
    expect(t.task()?.edits).toEqual([]);
  });
  it('asks which title is meant, and goes on with the answer', async () => {
    playing = [...LIBRARY, { id: 'tide-2', title: 'Tide Tables' }, { ...T('It'), id: 'it-1', year: 1990 } as Entry, { ...T('It'), id: 'it-2', year: 2017 } as Entry];
    const t = await run('take Tide and Night Ferry off the comedy channel');
    expect(lastSaid(t)).toBe('Which one do you mean: “Low Tide” or “Tide Tables”?');
    expect(t.task()?.edits ?? []).toEqual([]);
    await reply(t, 'tables');
    expect(t.task()).toMatchObject({ state: 'waiting', edits: [{ off: [{ title: 'Tide Tables' }, { title: 'Night Ferry' }] }] });
    const u = await run('take "It" off the comedy channel');
    expect(lastSaid(u)).toBe('Which one do you mean: “It (1990)” or “It (2017)”?');
    await reply(u, 'the second one');
    expect(u.task()?.edits).toMatchObject([{ off: [{ id: 'it-2' }] }]);
    expect((await run('take It (1990) off the comedy channel')).task()?.edits).toMatchObject([{ off: [{ id: 'it-1' }] }]);
  });
  it('knows a name with "and" in it, and one with a slip, which it says', async () => {
    playing = [...LIBRARY, T('Salt, Pepper and Rust')];
    expect((await run('take Salt, Pepper and Rust and Low Tide off the comedy channel')).task()?.edits).toMatchObject([{ off: [{ title: 'Salt, Pepper and Rust' }, { title: 'Low Tide' }] }]);
    const t = await run('take Night Fery off the comedy channel');
    expect(t.task()?.edits).toMatchObject([{ off: [{ title: 'Night Ferry' }] }]);
    expect(t.task()?.log).toContainEqual({ who: 'said', text: 'Took “Night Fery” to mean Night Ferry' });
  });
  it('says what it did not find, and does the rest', async () => {
    const t = await run('take Low Tide and Zebra Crossing off the comedy channel');
    expect(t.task()).toMatchObject({ state: 'waiting', edits: [{ off: [{ title: 'Low Tide' }] }] });
    expect(t.task()?.log.map((l) => l.text)).toContain('“Zebra Crossing” is not on “Comedy”');
  });
  it('says that a title a channel starts from goes on shaping it', async () => {
    const t = await run('take Kite Season off the comedy channel');
    expect(t.task()?.log.map((l) => l.text).join()).toContain('“Comedy” starts from “Kite Season”, so it goes on finding titles like that');
  });
  it('changes nothing when a title is off or on already', async () => {
    off.set('comedy', ['low-tide']);
    const t = await run('take Low Tide off the comedy channel');
    expect(t.task()).toMatchObject({ state: 'done' });
    expect(t.task()?.edits ?? []).toEqual([]);
    expect(t.task()?.log.map((l) => l.text).join()).toContain('“Low Tide” is off “Comedy” already');
    expect((await run('put Night Ferry back on the comedy channel')).task()?.log.map((l) => l.text).join()).toContain('“Night Ferry” is on “Comedy” already');
  });
  it('takes titles off a channel that is not made yet', async () => {
    const t = await run('make a channel like Night Ferry');
    await reply(t, 'take Low Tide off');
    expect(t.task()).toMatchObject({ state: 'waiting', channels: [{ total: 5, without: [{ title: 'Low Tide' }] }] });
    expect(t.task()?.channels?.[0]?.first.map((e) => e.title)).not.toContain('Low Tide');
    await reply(t, 'put Low Tide back');
    expect(t.task()).toMatchObject({ channels: [{ total: 6, without: [] }] });
  });
  it.each([
    ['take Zebra Crossing off the comedy channel', '“Zebra Crossing” is not on “Comedy”'], ['put Zebra Crossing back on the comedy channel', 'What a channel starts from is changed with Edit on its page'],
    ['take Low Tide off the family channel', 'Only whoever made it, or an administrator, can change it'], ['take Low Tide off the now watching channel', 'cannot be changed'],
    ['take Low Tide off the gardening channel', 'There is no channel called “gardening”'],
  ])('refuses titles in plain words: %s', async (text, why) => {
    const { task } = await run(text);
    expect(task()).toMatchObject({ state: 'failed' });
    expect(task()?.edits ?? []).toEqual([]);
    expect(task()?.log.at(-1)?.text).toContain(why);
  });
  it('asks whether a list or a channel is meant for a title too', async () => {
    lists = [...lists, list('laughs', 'Comedy', LIBRARY)];
    const t = await run('remove Low Tide from Comedy');
    expect(lastSaid(t)).toBe('Which one do you mean: the playlist “Comedy” or the channel “Comedy”?');
    await reply(t, 'the channel');
    expect(t.task()).toMatchObject({ changes: [], edits: [{ off: [{ title: 'Low Tide' }] }] });
    const u = await run('remove Low Tide from Comedy');
    await reply(u, 'the playlist');
    expect(u.task()).toMatchObject({ changes: [{ id: 'laughs', removed: [{ title: 'Low Tide' }] }] });
  });

  describe('with a language model', () => {
    it('takes titles off, held to what is on the channel', async () => {
      replies = [{ say: '', steps: [step({ do: 'takeOffChannel', list: 'Comedy', titles: ['Zebra Crossing'] })] }, { say: '', steps: [step({ do: 'takeOffChannel', list: 'Comedy', titles: ['Low Tide'] })] }];
      const { task } = await run('I am so tired of that tide thing on the funny channel');
      expect(asked[1]).toContain('“Zebra Crossing” is not on “Comedy”');
      expect(task()).toMatchObject({ state: 'waiting', edits: [{ off: [{ title: 'Low Tide' }] }] });
    });
    it('is given their names, and is not asked when the words are plain', async () => {
      replies = [{ say: '', steps: [step({ do: 'renameChannel', list: 'Old Westerns', title: 'Dusty Trails' })] }];
      await run('delete the comedy channel');
      expect(asked).toEqual([]);
      const { task } = await run('the cowboy channel deserves a better name, Dusty Trails');
      expect(JSON.parse(asked[0] ?? '')).toMatchObject({ channels: now() });
      expect(task()).toMatchObject({ state: 'waiting', edits: [{ title: 'Dusty Trails', renamedFrom: 'Old Westerns' }] });
    });
    it('is held to the real channels', async () => {
      replies = [{ say: '', steps: [step({ do: 'deleteChannel', list: 'Gardening' })] }, { say: '', steps: [step({ do: 'deleteChannel', list: 'Family' })] }, { say: '', steps: [step({ do: 'deleteChannel', list: 'Now watching' })] }];
      const { task } = await run('that green channel can go');
      expect(asked[1]).toContain('There is no channel called “Gardening”');
      expect(asked[2]).toContain('Only whoever made it');
      expect(task()).toMatchObject({ state: 'failed' });
      expect(task()?.edits ?? []).toEqual([]);
    });
    it('does not get to choose between two', async () => {
      replies = [{ say: '', steps: [step({ do: 'deleteChannel', list: 'Crime Nights' })] }];
      const { task } = await run('delete the crime channel');
      expect(asked).toEqual([]);
      expect(task()?.edits ?? []).toEqual([]);
      expect(lastSaid(await run('that crime channel can go'))).toBe('Which one do you mean: “Crime Nights” or “Crime Classics”?');
      replies = [{ say: '', steps: [step({ do: 'deleteChannel', list: 'Crime Nights' })] }];
      expect((await run('crime nights is a channel nobody needs')).task()?.edits).toMatchObject([{ title: 'Crime Nights' }]);
      replies = [{ say: '', steps: [step({ do: 'deleteChannel', list: 'crime' })] }, { say: '', steps: [step({ do: 'deleteChannel', list: 'Crime Nights' })] }];
      const third = await run('that crime channel can go');
      expect(lastSaid(third)).toContain('Which one do you mean');
      expect(third.task()?.edits ?? []).toEqual([]);
    });
    it('hears that it took a channel for a list, or the other way round', async () => {
      lists = [...lists, list('laughs', 'Comedy', COMEDIES)];
      replies = [{ say: '', steps: [step({ do: 'delete', list: 'Comedy' })] }];
      expect((await run('the funny playlist can go')).task()?.changes).toMatchObject([{ id: 'laughs', deleted: true }]);
      replies = [{ say: '', steps: [step({ do: 'delete', list: 'Comedy' })] }];
      expect(lastSaid(await run('the funny thing can go'))).toContain('the playlist “Comedy” or the channel “Comedy”');
      replies = [{ say: '', steps: [step({ do: 'deleteChannel', list: 'Comedy' })] }];
      expect((await run('the funny channel can go')).task()?.edits).toMatchObject([{ title: 'Comedy', deleted: true }]);
    });
  });
});

describe('agents', () => {
  async function agent(options: { when?: 'daily' | 'library' | 'manual'; auto?: boolean } = {}) {
    const made = await run('create a playlist called Laughs with comedies');
    made.runner.approve(made.id);
    await made.runner.idle();
    const id = made.runner.addAgent(made.id, { when: 'daily', auto: false, ...options });
    applied = [];
    const later = async (ms = 25 * 3600_000) => {
      const a = made.runner.view().agents[0];
      if (a) a.lastRun = Date.now() - ms;
      made.runner.tick({ library: true });
      await made.runner.idle();
    };
    return { runner: made.runner, id, later };
  }
  it('keeps the same list up to date instead of making another', async () => {
    const { runner, later } = await agent();
    comedies = [COMEDIES[0], COMEDIES[2], T('Kite Season')].filter((e) => e !== undefined);
    await later();
    expect(runner.view().tasks[0]).toMatchObject({ state: 'waiting', changes: [{ id: 'made-1', added: [{ title: 'Kite Season' }], removed: [{ title: 'Corner Bakery' }] }] });
    expect(applied).toEqual([]);
  });
  it('changes its own lists without asking only when told it may', async () => {
    const { runner, later } = await agent({ auto: true });
    comedies = [...COMEDIES, T('Kite Season')];
    await later();
    expect(applied).toHaveLength(1);
    expect(runner.view().agents[0]?.note).toContain('1 added');
  });
  it('leaves nothing behind when nothing changed, and never empties a list', async () => {
    const { runner, later } = await agent({ auto: true });
    await later();
    expect(runner.view()).toMatchObject({ tasks: [{ state: 'done' }], agents: [{ note: 'Nothing needed changing' }] });
    comedies = [];
    await later();
    expect(applied).toEqual([]);
    expect(runner.view().agents[0]?.note).toContain('Nothing in your library fits');
  });
  it('runs only when due, and not when switched off', async () => {
    const { runner, id, later } = await agent();
    comedies = [T('Kite Season')];
    await later(3600_000);
    expect(runner.view().tasks).toHaveLength(1);
    runner.changeAgent(id, { enabled: false });
    await later();
    expect(runner.view().tasks).toHaveLength(1);
    runner.runAgent(id);
    await runner.idle();
    expect(runner.view().tasks).toHaveLength(2);
  });
  it('stops when its list was deleted', async () => {
    const { runner, later } = await agent({ auto: true });
    lists = lists.filter((l) => l.id !== 'made-1');
    await later();
    expect(runner.view().agents[0]).toMatchObject({ enabled: false });
    expect(applied).toEqual([]);
  });
  it('replaces an answer nobody has looked at, and survives a restart', async () => {
    const { later } = await agent();
    comedies = [...COMEDIES, T('Kite Season')];
    await later();
    await later();
    const again = new Runner(world, structuredClone(saved));
    expect(again.view().tasks.filter((t) => t.state === 'waiting')).toHaveLength(1);
    expect(again.view().agents).toHaveLength(1);
  });
});
