import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Desk } from '@jellymind/agents';
import type { Card } from '@jellymind/app-logic';
import type { QueryPlan } from '@jellymind/contracts';
import { readPrompt, TitleIndex, type IndexItem, type PlanAnswer } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, LIBRARY, MOCK_USER, MockJellyfin, SITCOMS } from '@jellymind/jellyfin-mock';
import { ChannelService, ChannelStore, LibraryService, LocalLists, type Mind } from '@jellymind/viewer';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { namedIn, workOut } from '../src/main/channel-job.ts';
import { openDesk } from '../src/main/desk.ts';
import { JsonFile } from '../src/main/store-file.ts';

let mock: MockJellyfin;
let folder: string;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
  await assertMock(mock.url);
  folder = mkdtempSync(join(tmpdir(), 'jellymind-'));
});
afterEach(() => mock.stop());

const titles = new TitleIndex(LIBRARY.filter((i) => i.Type !== 'Episode').map((i) => ({ id: i.Id, type: i.Type, title: i.Name }) as IndexItem));
/** Reads for real, and finds by genre and kind only. */
const mind: Mind & { view(): { usable: boolean } } = {
  thinks: false, view: () => ({ usable: true }),
  read: async (text, lists) => readPrompt(text, { genres: ['Comedy', 'Drama', 'Mystery'], people: new Map(), titles, lists }),
  plan: async () => undefined,
  find: async (plan: QueryPlan, { only, not }) => {
    const f = plan.filters;
    const found = LIBRARY.filter((i) => i.Type !== 'Episode' && f.genres.every((g) => i.Genres?.includes(g)) && !f.notGenres.some((g) => i.Genres?.includes(g)) && (!f.types.length || f.types.includes(i.Type)) &&
      (!only || only.includes(i.Id)) && !not?.includes(i.Id));
    return { titles: found.map((i) => ({ id: i.Id, score: 1, why: [] })), episodes: [], meaning: false, leftOut: { genres: true, meaning: true } } as unknown as PlanAnswer;
  },
};
async function open(readOnly: boolean, as = MOCK_USER) {
  const client = new JellyfinClient({ url: mock.url, readOnly, allowTranscode: false, allowSignIn: true }, { deviceId: 't', deviceName: 't', version: '0' });
  await client.signIn(as.username, as.password);
  const library = new LibraryService(client, { lists: new LocalLists(new JsonFile(join(folder, 'lists.json'))) });
  await library.load();
  const signIns = mock.writes.length;
  const channels = new ChannelService(library, new ChannelStore(new JsonFile(join(folder, 'channels.json'))), async () => undefined);
  const desk = openDesk({
    library, channels, mind: () => mind, llm: () => undefined, file: new JsonFile<Desk>(join(folder, 'tasks.json')), changed: () => {}, listsChanged: () => {},
    explain: (e) => (e as Error).message,
  });
  const tell = async (text: string, save = true) => {
    const id = desk.start(text);
    await desk.idle();
    const task = () => desk.view().tasks.find((t) => t.id === id);
    if (save && task()?.state === 'waiting') {
      desk.approve(id);
      await desk.idle();
    }
    return { id, task: task() };
  };
  const list = (title: string) => library.lists.find((l) => l.title === title);
  const names = (title: string) => list(title)?.items.map((id) => library.known(id)?.title);
  return { library, channels, desk, tell, list, names, writes: () => mock.writes.slice(signIns).map((r) => r.route) };
}

it('keeps lists on this device in read-only mode, and sends nothing', async () => {
  const { tell, names, list, desk, writes } = await open(true);
  expect((await tell('create a playlist called Laughs with comedy movies')).task?.state).toBe('done');
  await tell('add Hollow Pines to Laughs');
  await tell('sort Laughs by title');
  expect(names('Laughs')).toEqual(['Arrival', 'Corner Bakery', 'Frost Line', 'Late Shift', 'The Quarry', 'Raincheck', 'Spare Keys']);
  await tell('remove the Comedy movies from Laughs and rename it to Pines');
  expect(names('Pines')).toEqual(['Arrival', 'Frost Line', 'The Quarry']);
  expect((await tell('add Night Ferry to Lost at Sea')).task?.state).toBe('failed');
  await tell('make a collection called Seas with Night Ferry, Low Tide');
  expect(list('Seas')).toMatchObject({ kind: 'collection', local: true });
  await tell('make a playlist called Copy with everything in Lost at Sea');
  expect(names('Copy')).toEqual(names('Lost at Sea'));
  expect(writes()).toEqual([]);

  // After a restart both are still there, and so is the history.
  const again = await open(true);
  expect(again.names('Pines')).toEqual(['Arrival', 'Frost Line', 'The Quarry']);
  expect(again.desk.view().tasks).toHaveLength(desk.view().tasks.length);
  await again.tell('delete Pines');
  expect(again.list('Pines')).toBeUndefined();
});

it('makes and changes lists without a genre', async () => {
  const { tell, names } = await open(true);
  await tell('make a playlist called Light with drama movies, no mysteries');
  expect(names('Light')?.toSorted()).toEqual(['Fern Valley', 'Glass Harbor', 'Paper Lanterns', 'The Long Orbit', 'Two Desk Lamps']);
  await tell('add mystery movies but no drama to Light');
  expect(names('Light')).toHaveLength(8);
  expect(names('Light')).not.toContain('Winter Observatory');
  // "Everything but" takes away the others, and not the ones it names.
  await tell('remove everything but dramas from Light');
  expect(names('Light')).toHaveLength(5);
  expect(names('Light')).not.toContain('Night Ferry');
});

it('changes playlists on the server, only after approval', async () => {
  const { tell, names, writes, desk } = await open(false);
  const { id, task } = await tell('create a playlist called Laughs with comedy movies', false);
  expect(task).toMatchObject({ state: 'waiting', changes: [{ local: false, added: { length: 4 } }] });
  expect(writes()).toEqual([]);
  desk.approve(id);
  await desk.idle();
  expect(writes()).toEqual(['POST /Playlists']);
  // Read back without an API key, because JellyMind knows what it made.
  expect(names('Laughs')).toHaveLength(4);
  await tell('remove Late Shift from Laughs and add Signal North to it and rename it to Mixed');
  expect(mock.contents('Mixed')).toEqual(['Spare Keys', 'Corner Bakery', 'Raincheck', 'Icebound', 'Static', 'Thaw']);
  await tell('sort Mixed by title');
  expect(mock.contents('Mixed')).toEqual(['Corner Bakery', 'Icebound', 'Raincheck', 'Spare Keys', 'Static', 'Thaw']);
  expect((await open(false)).names('Mixed')).toHaveLength(6);
  await tell('delete Mixed');
  expect(mock.contents('Mixed')).toBeUndefined();
});

it('changes collections on the server, and never deletes one', async () => {
  const { tell, writes } = await open(false);
  await tell('make a collection called Seas with Night Ferry and Low Tide');
  await tell('add Cold Pier to Seas and remove Low Tide from it');
  expect(mock.contents('Seas')).toEqual(['Night Ferry', 'Cold Pier']);
  const before = writes().length;
  expect((await tell('delete the Seas collection')).task).toMatchObject({ state: 'failed', changes: [] });
  expect((await tell('add Night Ferry to Deep Space')).task?.log.at(-1)?.text).toContain('rules on your server');
  expect(writes()).toHaveLength(before);
});

it('makes channels from plain words, on this device only', async () => {
  mock.titles.push(...structuredClone([...SITCOMS]));
  const { tell, channels, desk, writes } = await open(true);
  const plan = async (text: string) => {
    const { task } = await tell(text, false);
    const p = task?.channels?.[0];
    return { state: task?.state, title: p?.title, seeds: p?.seeds.map((s) => s.title), rules: p?.rules, total: p?.total, first: p?.first.map((e) => e.title), said: task?.log.slice(1).map((l) => l.text).join(' | ') };
  };
  const like = await plan('make a channel like The Branch');
  expect(like).toMatchObject({ state: 'waiting', title: 'More like The Branch', seeds: ['The Branch'], rules: undefined });
  expect(like.first).toEqual(expect.arrayContaining(['The Branch', 'Town Hall']));
  expect(like.first?.filter((t) => t === 'Agent Mallard' || t === 'Hey Marvin!')).toEqual([]);
  // Names with slips, one after "the show", and one that is not there.
  expect(await plan('create a channel from Five to a Bathroom and Shared Drivway')).toMatchObject({ title: 'Five to a Bathroom and Shared Driveway', seeds: ['Five to a Bathroom', 'Shared Driveway'] });
  expect((await plan('create a channel from Five to a Bathroom and Shared Drivway')).said).toContain('Took “Shared Drivway” to mean Shared Driveway');
  const some = await plan('start a channel called Sitcoms with The Branch, Zebra Crossing and the show Town Hall');
  expect(some).toMatchObject({ title: 'Sitcoms', seeds: ['The Branch', 'Town Hall'] });
  expect(some.said).toContain('Not in your library, so left out: “Zebra Crossing”');
  const comedies = [...LIBRARY, ...SITCOMS].filter((i) => i.Genres?.includes('Comedy')).length;
  expect(await plan('make a comedy channel')).toMatchObject({ title: 'Comedy', seeds: [], rules: { genres: ['Comedy'] }, total: comedies });
  const then = await plan('make a channel of comedies from 2016 called Then');
  expect(then).toMatchObject({ title: 'Then', rules: { genres: ['Comedy'], decades: [2010] } });
  expect(then.said).toContain('2016 became the 2010s');
  // Words that are neither: titles that fit them, and it says so.
  const words = await plan('make a channel about a lighthouse');
  expect(words).toMatchObject({ state: 'waiting', title: 'A lighthouse', seeds: ['Low Tide'] });
  expect(words.said).toContain('Nothing is called “a lighthouse”');
  for (const [text, why] of [
    ['make a channel like Zebra Crossing', 'Nothing in your library is called “Zebra Crossing”'], ['make a horror channel', 'Nothing in your library fits “Horror”'],
    ['make a channel about zebras', 'Nothing in your library fits “zebras”'], ['make a channel called Popcorn', 'Say what “Popcorn” should play'],
  ] as const) {
    const answer = await plan(text);
    expect([text, answer.state]).toEqual([text, 'failed']);
    expect(answer.said).toContain(why);
  }
  expect(channels.names()).toEqual([]);

  const { task } = await tell('make a channel like The Branch called Work');
  expect(task).toMatchObject({ state: 'done', channels: [{ done: true }] });
  const made = await channels.page(task?.channels?.[0]?.id ?? '');
  expect(made).toMatchObject({ channel: { title: 'Work', alike: true }, count: task?.channels?.[0]?.total });
  expect((await plan('make a comedy channel called Work')).said).toContain('There already is a channel called “Work”');
  expect(desk.view().agents).toEqual([]);
  expect(writes()).toEqual([]);
});

it('makes channels that leave things out, and keeps to it when titles are added', async () => {
  mock.titles.push(...structuredClone([...SITCOMS]));
  const { tell, channels, library, writes } = await open(true);
  const plan = async (text: string) => {
    const { task } = await tell(text, false);
    const p = task?.channels?.[0];
    return { state: task?.state, title: p?.title, seeds: p?.seeds.map((s) => s.title), rules: p?.rules, notGenres: p?.notGenres, first: p?.first.map((e) => e.title), said: task?.log.slice(1).map((l) => l.text).join(' | ') };
  };
  const all = await plan('make a comedy channel');
  expect(all.first).toEqual(expect.arrayContaining(['Agent Mallard', 'Hey Marvin!']));
  const less = await plan('make a comedy channel, no animation');
  expect(less).toMatchObject({ title: 'Comedy', rules: { genres: ['Comedy'] }, notGenres: ['Animation'] });
  expect(less.first).toEqual(all.first?.filter((t) => t !== 'Agent Mallard' && t !== 'Hey Marvin!'));
  // The title named stays, whatever its genre, and brings none of it.
  expect(await plan('make a channel like Agent Mallard without animation')).toMatchObject({ title: 'More like Agent Mallard', seeds: ['Agent Mallard'], notGenres: ['Animation'] });
  expect(await plan('make a channel like The Branch, no animation')).toMatchObject({ seeds: ['The Branch'], notGenres: ['Animation'] });
  expect(await plan('make a channel with anything but comedies')).toMatchObject({ title: 'No Comedy', rules: {}, notGenres: ['Comedy'] });
  // A mood with a genre of its own becomes that.
  const soft = await plan('make a comedy channel, not too scary');
  expect(soft).toMatchObject({ title: 'Comedy', notGenres: ['Horror'] });
  expect(soft.said).toContain('so “scary” became Horror');
  // One without can only count when titles are chosen. This index finds none by words, so nothing can tell.
  const dark = await plan('make a comedy channel, nothing too dark');
  expect(dark).toMatchObject({ state: 'waiting', rules: { genres: ['Comedy'] }, notGenres: undefined });
  expect(dark.said).toContain('not “dark”, so that part was not used');
  expect(channels.names()).toEqual([]);

  const { task } = await tell('make a comedy channel, no romance, called Laughs');
  const id = task?.channels?.[0]?.id ?? '';
  const on = async () => (await channels.page(id))?.titles.map((t) => t.title) ?? [];
  const before = await on();
  expect(before).toContain('Spare Keys');
  expect(before).not.toContain('Raincheck');
  const spare = LIBRARY.find((i) => i.Name === 'Spare Keys');
  mock.titles.push({ ...structuredClone(spare), Id: '9'.repeat(32), Name: 'Brand New Laughs' } as never, { ...structuredClone(spare), Id: '8'.repeat(32), Name: 'Brand New Hearts', Genres: ['Comedy', 'Romance'] } as never);
  await library.load();
  expect((await on()).toSorted()).toEqual([...before, 'Brand New Laughs'].toSorted());
  expect(writes()).toEqual([]);
});

it('starts a channel from titles without a mood, where an index can tell', async () => {
  const { library } = await open(true);
  const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
  const asked: string[] = [];
  const service = (spared: boolean) => new ChannelService(library, new ChannelStore(new JsonFile(join(folder, 'other.json'))), async () => undefined, async (text) => {
    asked.push(text);
    return { hits: [{ id: id('Hollow Pines'), score: 1 }, { id: id('Low Tide'), score: 1 }], genres: [], spared };
  });
  const make = (channels: ChannelService) => workOut({ do: 'channel', find: 'cosy mystery', avoid: ['dark'] }, true, { titles: library.titles(), channels, find: () => undefined });
  const { plan, notes } = await make(service(true));
  expect(asked).toEqual(['cosy, not too dark']);
  expect(plan.seeds.length).toBeGreaterThan(0);
  expect(plan.title).toBe('Cosy mystery');
  expect(notes.join()).toContain('chosen to be none that are “dark”');
  const without = await make(service(false));
  expect(without.notes.join()).toContain('so that part was not used');
});

it('renames and deletes channels, on this device only, and brings back all of one', async () => {
  const { tell, channels, desk, writes } = await open(true);
  const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
  // The longest range of lengths is Infinity, which JSON does not have.
  const comedy = await channels.save({ title: 'Comedy', seed: 7, unwatched: true, without: [id('Raincheck')], rules: { genres: ['Comedy'], runtimes: [Infinity] } });
  const ferry = await channels.save({ title: 'Boats', seed: 8, items: [id('Night Ferry')], alike: true, reach: 'wide' });
  const before = channels.one(comedy);
  const waiting = await tell('rename the comedy channel to Laughs', false);
  expect(waiting.task).toMatchObject({ state: 'waiting', edits: [{ id: comedy, title: 'Laughs', renamedFrom: 'Comedy' }] });
  // Changed elsewhere while the viewer was asked: only the name is new.
  await channels.save({ ...before, seed: 9 } as Parameters<typeof channels.save>[0]);
  desk.approve(waiting.id);
  await desk.idle();
  expect(channels.one(comedy)).toEqual({ ...before, seed: 9, title: 'Laughs' });

  const { id: task } = await tell('get rid of the laughs channel');
  expect(channels.names()).toEqual(['Boats']);
  // Also after a restart.
  const again = await open(true);
  expect(again.channels.names()).toEqual(['Boats']);
  await again.desk.undo(task);
  expect(again.channels.one(comedy)).toEqual({ ...before, seed: 9, title: 'Laughs' });

  expect((await again.tell('delete all my channels')).task).toMatchObject({ state: 'done', edits: [{ deleted: true }, { deleted: true }] });
  expect(again.channels.names()).toEqual([]);
  await again.channels.save({ title: 'Boats', id: ferry, seed: 1, items: [id('Night Ferry')] });
  await expect(again.desk.undo(again.desk.view().tasks[0]?.id ?? '')).rejects.toThrow('“Boats” is back already');
  expect(writes().filter((r) => r !== 'POST /Users/AuthenticateByName')).toEqual([]);
});

it('takes single titles off a channel, on this device only, and puts them back', async () => {
  const { tell, channels, desk, writes } = await open(true);
  const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
  const comedy = await channels.save({ title: 'Comedy', seed: 7, without: [id('Raincheck')], rules: { genres: ['Comedy'] } });
  const plays = async () => (await channels.preview(channels.one(comedy) as Parameters<typeof channels.preview>[0])).map((c) => c.title);
  expect(await plays()).toContain('Late Shift');
  const waiting = await tell('take Late Shift and Spare Keyes off the comedy channel', false);
  expect(waiting.task).toMatchObject({ state: 'waiting', edits: [{ off: [{ title: 'Late Shift' }, { title: 'Spare Keys' }] }] });
  // Changed elsewhere while the viewer was asked: that stays.
  await channels.save({ ...channels.one(comedy), title: 'Laughs', without: [id('Raincheck'), id('Corner Bakery')] } as Parameters<typeof channels.save>[0]);
  desk.approve(waiting.id);
  await desk.idle();
  expect(channels.one(comedy)).toMatchObject({ title: 'Laughs', without: ['Raincheck', 'Corner Bakery', 'Late Shift', 'Spare Keys'].map(id), rules: { genres: ['Comedy'] } });
  expect(await plays()).not.toContain('Late Shift');
  // Also one that was taken off in the editor.
  const { task } = await tell('put Raincheck and Late Shift back on the laughs channel');
  expect(task).toMatchObject({ state: 'done', edits: [{ done: true, back: [{ title: 'Raincheck' }, { title: 'Late Shift' }] }] });
  expect(channels.one(comedy)?.without).toEqual(['Corner Bakery', 'Spare Keys'].map(id));
  expect((await tell('take Night Ferry off the laughs channel')).task?.log.at(-1)?.text).toContain('“Night Ferry” is not on “Laughs”');

  // From one that is not made yet, and then made without it.
  const plan = await tell('make a comedy channel called Work', false);
  desk.reply(plan.id, 'take Late Shift off');
  await desk.idle();
  desk.approve(plan.id);
  await desk.idle();
  expect(channels.one(channels.kept().find((c) => c.title === 'Work')?.id ?? '')).toMatchObject({ without: [id('Late Shift')] });
  expect(writes()).toEqual([]);
});

it('says that a channel made from what is watched cannot be changed', async () => {
  const { tell, library, channels } = await open(true);
  await library.setPlayed(LIBRARY.find((i) => i.Name === 'Night Ferry')?.Id ?? '', true);
  const automatic = (await channels.list()).find((c) => c.automatic)?.channel.title;
  expect(automatic).toBeDefined();
  const { task } = await tell(`delete the ${automatic} channel`);
  expect(task).toMatchObject({ state: 'failed' });
  expect(task?.log.at(-1)?.text).toContain(`“${automatic}” is made for you from what you watch, so it cannot be renamed or deleted`);
});

it('finds names that have "and" or a comma in them', () => {
  const shows = ['Parks and Recreation', 'The Office', 'The Middle', 'Me, Myself and Irene', 'Modern Family'].map((title) => ({ id: title, title }) as Card);
  const index = new TitleIndex(shows as unknown as IndexItem[]);
  const by = (name: string, atLeast: number) => shows.find((s) => s.id === index.find(name, { atLeast, limit: 1 })[0]?.item.id);
  const named = (text: string, loose = false) => {
    const { cards, missing } = namedIn(text, by, loose);
    return [cards.map((c) => c.title), missing];
  };
  expect(named('The Office, Parks and Recreation and The Middle')).toEqual([['The Office', 'Parks and Recreation', 'The Middle'], []]);
  expect(named('Me, Myself and Irene and the show Modern Family')).toEqual([['Me, Myself and Irene', 'Modern Family'], []]);
  expect(named('Parks and Recreaton & The Midle', true)).toEqual([['Parks and Recreation', 'The Middle'], []]);
  // Not taken for a title with a slip in it, unless names were asked for or one of them is exact.
  expect(named('The Offise')).toEqual([[], ['The Offise']]);
  expect(named('The Offise and The Middle, Zebra')).toEqual([['The Office', 'The Middle'], ['Zebra']]);
});

it('says so when the account may not make a collection', async () => {
  const { tell } = await open(false, { username: 'child', password: 'child' });
  const { task } = await tell('make a collection called Mine with Cold Pier');
  expect(task?.state).toBe('waiting');
  expect(task?.log.at(-1)?.who).toBe('problem');
});
