import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Draft, plain, Refusal, Runner, type Desk, type Entry, type ListChange, type ListState, type World } from '../src/index.ts';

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
      plan: { title: step.title ?? `More like ${seeds[0]?.title}`, seeds, alike: step.alike ?? true, total: 5, first: seeds, ...(step.rules ? { rules: step.rules } : {}) },
      notes: missing.map((n) => `Not in your library: ${n}`),
    };
  },
  makeChannel: async (plan) => {
    if (failing) throw new Error('no');
    madeChannels.push(plan.title);
    return `channel-${madeChannels.length}`;
  },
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
const step = (x: object) => ({ kind: null, list: null, title: null, find: null, titles: [], by: null, rules: null, ...x });

beforeEach(() => {
  lists = [
    list('local', 'Rainy Days', [T('Night Ferry'), T('Low Tide')]), list('server', 'On the server', [T('Late Shift')], { local: false }),
    list('smart', 'Rules', [T('Low Tide')], { smart: true, local: false }), list('box', 'Harbours', [T('Low Tide')], { kind: 'collection', local: false }),
  ];
  [readOnly, comedies, replies, asked, applied, failing, madeChannels] = [true, COMEDIES, undefined, [], [], false, []];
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
  it('does what it can alone when the model is of no help', async () => {
    replies = Array.from({ length: 3 }, () => ({ say: '', steps: [step({ do: 'add', list: 'Nothing', find: 'comedies' })] }));
    const { task } = await run('make a channel for a foggy evening');
    expect(task()).toMatchObject({ state: 'waiting', channels: [{ seeds: [{ title: 'Low Tide' }] }] });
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
