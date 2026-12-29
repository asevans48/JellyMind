import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, LIBRARY, MOCK_API_KEY, MockJellyfin, SITCOMS } from '@jellymind/jellyfin-mock';
import { titleOf, type Card, type Hit } from '@jellymind/app-logic';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ChannelStore } from '../src/main/channel-store.ts';
import { ChannelService, type Meaning } from '../src/main/channels.ts';
import { LibraryService } from '../src/main/library.ts';
import { Overlay } from '../src/main/overlay.ts';

let mock: MockJellyfin;
let folder: string;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
  await assertMock(mock.url);
  folder = mkdtempSync(join(tmpdir(), 'jellymind-'));
});
afterEach(async () => {
  expect(mock.writes).toEqual([]);
  await mock.stop();
});

const id = (title: string) => [...LIBRARY, ...SITCOMS].find((i) => i.Name === title)?.Id ?? '';
async function service(similar: (id: string) => Promise<(string | Hit)[] | undefined> = async () => [], meaning?: Meaning) {
  const client = new JellyfinClient(
    { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false },
    { deviceId: 't', deviceName: 't', version: '0' },
  );
  await client.connect();
  const library = new LibraryService(client, { marks: new Overlay(join(folder, 'changes.json')) });
  await library.load();
  // Far above any floor, unless a score is given.
  const near = async (about: string) => (await similar(about))?.map((x) => (typeof x === 'string' ? { id: x, score: 9 } : x));
  return { library, channels: new ChannelService(library, new ChannelStore(join(folder, 'channels.json')), near, meaning) };
}
const settings = { seed: 1 };
const page = async (channels: ChannelService, channel: string, entries?: number) => {
  const found = await channels.page(channel, entries);
  if (!found) throw new Error('gone');
  return found;
};
const names = (cards: readonly Card[]) => cards.map((c) => c.title);
/** Who is on: the titles of the first time round. */
const members = async (channels: ChannelService, channel: string) =>
  (await page(channels, channel)).lineup.filter((e) => !e.round).map((e) => e.seriesTitle ?? e.title).toSorted();

it('makes, changes and deletes a channel, and keeps it after a restart', async () => {
  const { channels, library } = await service();
  const made = await channels.save({ ...settings, title: 'Cold', items: [id('Signal North'), id('Low Tide'), id('Hollow Pines')] });
  expect(await members(channels, made)).toEqual(['Hollow Pines', 'Low Tide', 'Signal North']);
  await library.setPlayed(id('Icebound'), true);
  const shown = names((await page(channels, made)).lineup);

  const again = (await service()).channels;
  expect(names((await page(again, made)).lineup)).toEqual(shown);
  expect((await again.list()).filter((c) => !c.automatic)).toMatchObject([{ channel: { id: made, title: 'Cold' }, count: 3 }]);
  expect(await again.save({ ...settings, id: made, title: 'Colder', items: [id('Low Tide')] })).toBe(made);
  expect((await again.list()).filter((c) => !c.automatic)).toMatchObject([{ channel: { title: 'Colder' }, count: 1 }]);
  await again.remove(made);
  expect(await again.page(made)).toBeUndefined();
  expect((await (await service()).channels.list()).filter((c) => !c.automatic)).toEqual([]);
});

it('opens a file of the first version, whose channels play only what was chosen', async () => {
  const old = { id: 'a'.repeat(32), title: 'Old', order: 'order', seed: 3, items: [id('Low Tide'), id('Night Ferry')] };
  writeFileSync(join(folder, 'channels.json'), JSON.stringify([old, { ...old, id: 'b'.repeat(32), items: undefined, rules: { runtimes: [-1] } }]));
  const { channels } = await service(async () => [id('Cold Pier')]);
  expect(await members(channels, old.id)).toEqual(['Low Tide', 'Night Ferry']);
  expect((await page(channels, 'b'.repeat(32))).channel.rules).toEqual({ runtimes: [Infinity] });
});

it('fills a channel with what is like its titles, now and later', async () => {
  const like: Record<string, string[]> = { [id('Low Tide')]: ['Cold Pier', 'Night Ferry'].map(id), [id('Raincheck')]: [id('Spare Keys')] };
  let ready = true;
  const { channels, library } = await service(async (about) => {
    if (!ready) throw new Error('not running');
    return like[about] ?? [];
  });
  const items = [id('Low Tide'), id('Raincheck')];
  const made = await channels.save({ ...settings, title: 'Seeds', items, alike: true });
  expect(await members(channels, made)).toEqual(['Cold Pier', 'Low Tide', 'Night Ferry', 'Raincheck', 'Spare Keys']);
  const before = names((await page(channels, made)).lineup);
  const pier = mock.titles.find((t) => t.Name === 'Cold Pier');
  mock.titles.push({ ...structuredClone(pier as NonNullable<typeof pier>), Id: 'f'.repeat(32), Name: 'Warm Pier' });
  await library.load();
  like[id('Low Tide')]?.push('f'.repeat(32));
  expect(await members(channels, made)).toContain('Warm Pier');
  // The others keep their order.
  expect(names((await page(channels, made)).lineup.filter((e) => !e.round && e.title !== 'Warm Pier'))).toEqual(before.slice(0, 5));
  mock.titles.splice(mock.titles.findIndex((t) => t.Name === 'Cold Pier'), 1);
  library.setHidden(id('Spare Keys'), true);
  await library.load();
  expect(await members(channels, made)).toEqual(['Low Tide', 'Night Ferry', 'Raincheck', 'Warm Pier']);
  // Without the index, the cards say what is alike.
  ready = false;
  const paper = await members(channels, made);
  expect(paper).toEqual(expect.arrayContaining(['Night Ferry', 'Corner Bakery']));
  expect(paper).not.toContain('Spare Keys');
  ready = true;
  expect(await members(channels, made)).toHaveLength(4);
  await channels.save({ ...settings, id: made, title: 'Seeds', items, alike: false });
  expect(await members(channels, made)).toEqual(['Low Tide', 'Raincheck']);
});

it('keeps cartoons and what is for another audience off a sitcom, however like it they are', async () => {
  mock.titles.push(...structuredClone([...SITCOMS]));
  const shows = SITCOMS.flatMap((i) => (i.Type === 'Episode' ? [] : [i.Name]));
  const others = (title: string) => shows.filter((s) => s !== title).map((s, i) => ({ id: id(s), score: 5 - i / 10 }));
  const { channels, library } = await service(async (about) => others(SITCOMS.find((i) => i.Id === about)?.Name ?? ''));
  const make = (title: string) => channels.save({ ...settings, title, items: [id(title)], alike: true });
  const [family, office, cartoon] = [await make('Five to a Bathroom'), await make('The Branch'), await make('Hey Marvin!')];
  expect(await members(channels, family)).toEqual(['Five to a Bathroom', 'Full House Rules', 'Shared Driveway', 'The Branch', 'Town Hall']);
  expect(await members(channels, office)).toEqual(['Five to a Bathroom', 'Full House Rules', 'Shared Driveway', 'Staff Party', 'The Branch', 'Town Hall']);
  expect(await members(channels, cartoon)).toEqual(['Hey Marvin!']);
  // The count is what is on it.
  expect((await channels.list()).map((c) => [c.channel.title, c.count])).toEqual([['Five to a Bathroom', 5], ['Hey Marvin!', 1], ['The Branch', 6]]);
  // One made from what was watched has the same boundary, and so has one without the index.
  await library.setPlayed(id('The Branch'), true);
  expect((await channels.list()).find((c) => c.reason)).toMatchObject({ channel: { title: 'More like The Branch' }, count: 6 });
  const { channels: without } = await service(async () => undefined);
  const paper = await members(without, office);
  expect(paper).toEqual(expect.arrayContaining(['Town Hall', 'Staff Party']));
  expect(paper.filter((t) => t === 'Agent Mallard' || t === 'Hey Marvin!')).toEqual([]);
});

it('takes only what stands out, as close as the channel asks for', async () => {
  const like = [['Night Ferry', 2.4], ['Copper Wire', 1.7], ['Cold Pier', 1.2], ['Velvet Circuit', 0.9]] as const;
  const asked: string[] = [];
  const { channels } = await service(async (about) => {
    asked.push(about);
    return like.map(([title, score]) => ({ id: id(title), score }));
  });
  const on = async (reach?: 'close' | 'normal' | 'wide') => members(channels, await channels.save({ ...settings, title: `Reach ${reach}`, items: [id('Low Tide')], alike: true, reach }));
  expect(await on('close')).toEqual(['Low Tide', 'Night Ferry']);
  expect(await on()).toEqual(['Copper Wire', 'Low Tide', 'Night Ferry']);
  expect(await on('normal')).toEqual(await on());
  expect(await on('wide')).toEqual(['Cold Pier', 'Copper Wire', 'Low Tide', 'Night Ferry']);
  // One question serves them all.
  asked.length = 0;
  await channels.list();
  expect(asked).toEqual([id('Low Tide')]);
});

it('may be small: a show that nothing is like still makes a channel', async () => {
  const { channels } = await service(async () => []);
  const made = await channels.save({ ...settings, title: 'Alone', items: [id('Hollow Pines')], alike: true });
  const { count, lineup } = await page(channels, made, 4);
  // The index said that nothing is like it, so the cards are not asked for a second opinion.
  expect([count, names(lineup)]).toEqual([1, ['Arrival', 'The Quarry', 'Frost Line', 'Arrival']]);
});

it('leaves out what was taken off, with all its episodes, and keeps its place when titles go', async () => {
  const { channels } = await service(async () => [id('Low Tide'), id('Cold Pier'), id('Velvet Circuit')]);
  const draft = { ...settings, title: 'Mine', items: [id('Night Ferry'), id('Hollow Pines')], alike: true };
  const made = await channels.save(draft);
  const [, second] = (await page(channels, made)).lineup;
  await channels.started({ id: made, round: second?.round ?? 0 }, second?.id ?? '');
  const before = (await page(channels, made)).lineup.filter((e) => !e.round).map(titleOf);
  expect(before.length).toBeGreaterThan(2);
  // What is being watched goes, and what followed it comes forward.
  const gone = before[0] ?? '';
  await channels.save({ ...draft, id: made, without: [gone] });
  const after = await page(channels, made);
  expect(after.lineup.filter((e) => !e.round).map(titleOf)).toEqual(before.slice(1));
  expect(after.titles.map((t) => t.id)).not.toContain(gone);
  await channels.save({ ...draft, id: made, without: [id('Hollow Pines')] });
  expect((await page(channels, made)).lineup.some((e) => e.seriesId)).toBe(false);
  await channels.save({ ...draft, id: made });
  expect((await page(channels, made)).titles.map((t) => t.title)).toContain('Hollow Pines');
});

it('follows the library with rules: new titles come on, deleted ones leave', async () => {
  const { channels, library } = await service();
  const crime = await channels.save({ ...settings, title: 'Crime', rules: { genres: ['Crime'] } });
  const picked = await channels.save({ ...settings, title: 'Picked', items: [id('Late Shift'), id('Copper Wire')] });
  expect(await members(channels, crime)).toEqual(['Copper Wire', 'Late Shift']);
  const wire = mock.titles.find((t) => t.Name === 'Copper Wire');
  mock.titles.push({ ...structuredClone(wire as NonNullable<typeof wire>), Id: 'f'.repeat(32), Name: 'Brass Wire' });
  mock.titles.splice(mock.titles.findIndex((t) => t.Name === 'Late Shift'), 1);
  await library.load();
  expect(await members(channels, crime)).toEqual(['Brass Wire', 'Copper Wire']);
  expect(await members(channels, picked)).toEqual(['Copper Wire']);
});

it('moves only the channel that is watched', async () => {
  const { channels, library } = await service();
  const shows = [id('Hollow Pines'), id('Signal North')];
  const one = await channels.save({ ...settings, title: 'One', items: shows });
  const two = await channels.save({ ...settings, title: 'Two', items: [...shows, id('Low Tide')] });
  const rules = await channels.save({ ...settings, title: 'Rules', rules: { genres: ['Mystery'] } });
  const start = names((await page(channels, one)).lineup);
  const others = async (c: ChannelService) => [names((await page(c, two)).lineup), names((await page(c, rules)).lineup)];
  const still = await others(channels);
  const watch = async (to: number, times: number) => {
    for (let i = 0; i < times; i++) {
      const [entry] = (await page(channels, one)).lineup;
      if (!entry) throw new Error('empty');
      await channels.started({ id: one, round: entry.round }, entry.id);
      await library.record(entry.id, to, 2880, 'stop');
      if (to > 2700) await channels.finished(one, entry.id);
    }
  };
  // Half-way through, it stays in front.
  await watch(1200, 1);
  const half = await page(channels, one);
  expect(half.current).toBe(true);
  expect(half.lineup.slice(0, 2)).toMatchObject([{ title: start[0], position: 1200 }, { title: start[1] }]);
  await watch(2880, 3);
  expect(names((await page(channels, one)).lineup).slice(0, 5)).toEqual(start.slice(3, 8));
  expect(await others(channels)).toEqual(still);
  // Nor after a restart, and an entry further on passes over what is before it.
  const again = (await service()).channels;
  expect(await others(again)).toEqual(still);
  const { lineup } = await page(again, two);
  const later = lineup[2] as (typeof lineup)[0];
  await again.started({ id: two, round: later.round }, later.id);
  const now = await page(again, two);
  expect(now.current).toBe(true);
  expect(now.lineup[0]).toMatchObject({ id: later.id, round: later.round });
  expect(now.lineup.slice(0, 4).map(titleOf)).toEqual(lineup.slice(2, 6).map(titleOf));
});

it('goes on with another stretch when one is over, without an end', async () => {
  const { channels, library } = await service();
  const made = await channels.save({ ...settings, title: 'Short', items: [id('Hollow Pines'), id('Low Tide')] });
  const first = (await page(channels, made)).lineup;
  expect(first).toHaveLength(40);
  const last = first.at(-1) as (typeof first)[0];
  await channels.started({ id: made, round: last.round }, last.id);
  // This is what the player asks for during the last entry.
  const next = (await page(channels, made)).lineup;
  expect(next[0]).toMatchObject({ id: last.id, round: last.round });
  expect(titleOf(next[1] as Card)).not.toBe(titleOf(last));
  expect(next).toHaveLength(40);
  expect(library.localChanges).toBe(0);
});

it('leaves watched titles out when asked to, and says nothing is left', async () => {
  const { channels, library } = await service();
  const made = await channels.save({ ...settings, title: 'New to me', unwatched: true, items: [id('Hollow Pines'), id('Low Tide')] });
  await library.setPlayed(id('Low Tide'), true);
  await library.setPlayed(id('Arrival'), true);
  expect(names((await page(channels, made)).lineup)).toEqual(['The Quarry', 'Frost Line']);
  await library.setPlayed(id('Hollow Pines'), true);
  expect(await page(channels, made)).toMatchObject({ count: 2, lineup: [] });
});

it('makes channels from what the viewer is watching', async () => {
  const alike = ['Low Tide', 'Cold Pier', 'Velvet Circuit', 'Copper Wire'].map(id);
  const { channels, library } = await service(async (about) => (about === id('Hollow Pines') ? [id('Signal North')] : alike));
  expect(await channels.list()).toEqual([]);
  await library.setPlayed(id('Arrival'), true);
  await library.setPlayed(id('Night Ferry'), true);
  const list = await channels.list();
  // One title is too few for a channel like Hollow Pines, and it has no genre in common.
  expect(list.map((c) => [c.channel.title, c.count, c.automatic])).toEqual([['Now watching', 1, true], ['More like Night Ferry', 5, true]]);
  expect(names((await page(channels, 'now')).lineup).slice(0, 3)).toEqual(['The Quarry', 'Frost Line', 'Arrival']);
  // It never waits, since what is next in those shows is all it is about.
  await library.setPlayed(id('The Quarry'), true);
  expect(names((await page(channels, 'now')).lineup)[0]).toBe('Frost Line');
  const like = `like:${id('Night Ferry')}`;
  expect(await members(channels, like)).toEqual(['Cold Pier', 'Copper Wire', 'Low Tide', 'Night Ferry', 'Velvet Circuit']);
  // Keeping it keeps what it starts from.
  const { channel } = await page(channels, like);
  expect(channel).toMatchObject({ items: [id('Night Ferry')], alike: true });
  for (const title of ['Cold Pier', 'Low Tide', 'Velvet Circuit']) library.setHidden(id(title), true);
  expect((await channels.list()).map((c) => c.channel.title)).toEqual(['Now watching']);
});

it('makes one like a show that is in progress, by its genres while the index is not ready', async () => {
  const { channels, library } = await service(() => Promise.reject(new Error('not running')));
  await library.setPlayed(id('Arrival'), true);
  expect((await channels.list()).map((c) => c.channel.title)).toEqual(['Now watching', 'More like Hollow Pines']);
  const on = await members(channels, `like:${id('Hollow Pines')}`);
  expect(on).toEqual(expect.arrayContaining(['Hollow Pines', 'Winter Observatory']));
});

it('asks the server for little to show a guide of five channels', async () => {
  const { channels } = await service(async () => ['Hollow Pines', 'Signal North', 'Low Tide', 'Cold Pier'].map(id));
  for (const [i, title] of ['Low Tide', 'Cold Pier', 'Night Ferry', 'Raincheck'].entries()) await channels.save({ seed: i, title, items: [id(title)], alike: true });
  await channels.save({ seed: 9, title: 'Shows', rules: { type: 'Series' } });
  const open = async () => {
    const from = mock.requests.length;
    for (const { channel } of await channels.list()) await channels.page(channel.id, 5);
    return mock.requests.length - from;
  };
  // What is in progress, for the automatic channels, and the episodes of the shows that are on, once each.
  expect(await open()).toBe(5);
  expect(await open()).toBe(3);
});

it('leaves specials out, and has no turn for a show with nothing else', async () => {
  const thaw = mock.titles.find((t) => t.Name === 'Thaw');
  for (const t of mock.titles) if (t.SeriesName === 'Hollow Pines') t.ParentIndexNumber = 0;
  mock.titles.push({ ...structuredClone(thaw as NonNullable<typeof thaw>), Id: 'f'.repeat(32), Name: 'Behind the ice', ParentIndexNumber: 0, IndexNumber: 1 });
  const { channels, library } = await service();
  const made = await channels.save({ ...settings, title: 'Shows', items: [id('Hollow Pines'), id('Signal North')] });
  expect(names((await page(channels, made)).lineup).slice(0, 4)).toEqual(['Icebound', 'Static', 'Thaw', 'Icebound']);
  const extras = await channels.save({ ...settings, title: 'Extras', items: [id('Hollow Pines')] });
  expect(await page(channels, extras)).toMatchObject({ count: 1, lineup: [] });
  // They are still on the page of the show.
  expect(names((await library.details(id('Signal North'))).episodes)).toContain('Behind the ice');
});

it('finds channels by what is on them, with and without the index', async () => {
  const like = ['The Long Orbit', 'Second Sun', 'Monolith Nine'].map(id);
  let meaning: Awaited<ReturnType<Meaning>> = { hits: like.map((x, i) => ({ id: x, score: 1 / (60 + i) })), genres: [] };
  const { channels, library } = await service(undefined, async () => meaning);
  const far = await channels.save({ ...settings, title: 'Far away', items: [id('Second Sun'), id('Monolith Nine'), id('Raincheck')] });
  await channels.save({ ...settings, title: 'Kitchen', items: [id('Corner Bakery')] });
  expect(await channels.search('space adventures')).toEqual({ fits: [{ id: far, titles: ['Second Sun', 'Monolith Nine'], genres: [] }], seeds: like });
  // Typing asks the server for nothing.
  const asked = mock.requests.length;
  library.setHidden(id('The Long Orbit'), true);
  expect((await channels.search('space')).seeds).toEqual(like.slice(1));
  meaning = undefined;
  expect((await channels.search('rival bakers')).fits.map((f) => f.titles)).toEqual([['Corner Bakery']]);
  expect(await channels.search('lighthouse')).toEqual({ fits: [], seeds: [id('Low Tide')] });
  expect(await channels.search('zebra')).toEqual({ fits: [], seeds: [] });
  expect(mock.requests.length).toBe(asked);
});
