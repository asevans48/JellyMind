import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, LIBRARY, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ChannelService, ChannelStore } from '../src/main/channels.ts';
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

const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
async function service(similar: (id: string) => Promise<string[]> = async () => []) {
  const client = new JellyfinClient(
    { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false },
    { deviceId: 't', deviceName: 't', version: '0' },
  );
  await client.connect();
  const library = new LibraryService(client, new Overlay(join(folder, 'changes.json')));
  await library.load();
  return { library, channels: new ChannelService(library, new ChannelStore(join(folder, 'channels.json')), similar) };
}
const settings = { order: 'order', seed: 1 } as const;
const lineup = async (channels: ChannelService, channel: string) => (await channels.page(channel))?.lineup.map((c) => c.title);

it('makes, changes and deletes a channel, and keeps it after a restart', async () => {
  const { channels, library } = await service();
  const made = channels.save({ ...settings, title: 'Cold', items: [id('Signal North'), id('Low Tide'), id('Hollow Pines')] });
  expect((await lineup(channels, made))?.slice(0, 5)).toEqual(['Icebound', 'Low Tide', 'Arrival', 'Static', 'The Quarry']);
  await library.setPlayed(id('Icebound'), true);
  expect((await lineup(channels, made))?.slice(0, 3)).toEqual(['Low Tide', 'Arrival', 'Static']);

  const again = (await service()).channels;
  expect(await again.list()).toMatchObject([{ automatic: true, channel: { id: 'now' } }, { channel: { id: made, title: 'Cold' }, count: 3 }]);
  expect(again.save({ ...settings, id: made, title: 'Colder', items: [id('Low Tide')] })).toBe(made);
  expect((await again.list()).filter((c) => !c.automatic)).toMatchObject([{ channel: { title: 'Colder' }, count: 1 }]);
  again.remove(made);
  expect(await again.page(made)).toBeUndefined();
  expect((await (await service()).channels.list()).filter((c) => !c.automatic)).toEqual([]);
});

it('follows the library with rules: new titles come on, deleted ones leave', async () => {
  const { channels, library } = await service();
  const crime = channels.save({ ...settings, title: 'Crime', rules: { genres: ['Crime'] } });
  const picked = channels.save({ ...settings, title: 'Picked', items: [id('Late Shift'), id('Copper Wire')] });
  expect(await lineup(channels, crime)).toEqual(['Copper Wire', 'Late Shift']);
  const wire = mock.titles.find((t) => t.Name === 'Copper Wire');
  mock.titles.push({ ...structuredClone(wire as NonNullable<typeof wire>), Id: 'f'.repeat(32), Name: 'Brass Wire' });
  mock.titles.splice(mock.titles.findIndex((t) => t.Name === 'Late Shift'), 1);
  await library.load();
  expect(await lineup(channels, crime)).toEqual(['Brass Wire', 'Copper Wire']);
  expect(await lineup(channels, picked)).toEqual(['Copper Wire']);
});

it('keeps the longest runtime apart from an unknown one in the file', async () => {
  const { channels } = await service();
  const long = channels.save({ ...settings, title: 'Long', rules: { runtimes: [Infinity, 150, null] } });
  expect((await (await service()).channels.page(long))?.channel.rules).toEqual({ runtimes: [Infinity, 150, null] });
});

it('leaves watched titles out when asked to, and says nothing is left', async () => {
  const { channels, library } = await service();
  const made = channels.save({ ...settings, title: 'New to me', unwatched: true, items: [id('Hollow Pines'), id('Low Tide')] });
  await library.setPlayed(id('Low Tide'), true);
  await library.setPlayed(id('Arrival'), true);
  expect(await lineup(channels, made)).toEqual(['The Quarry', 'Frost Line']);
  await library.setPlayed(id('Hollow Pines'), true);
  expect(await channels.page(made)).toMatchObject({ count: 2, lineup: [] });
});

it('makes channels from what the viewer is watching', async () => {
  const alike = ['Low Tide', 'Cold Pier', 'Glass Harbor', 'Copper Wire'].map(id);
  const { channels, library } = await service(async (about) => (about === id('Night Ferry') ? alike : [id('Signal North')]));
  expect(await channels.list()).toEqual([]);
  await library.setPlayed(id('Arrival'), true);
  await library.setPlayed(id('Night Ferry'), true);
  const list = await channels.list();
  // One title is too few for a channel like Hollow Pines.
  expect(list.map((c) => [c.channel.title, c.count, c.automatic])).toEqual([['Now watching', 1, true], ['More like Night Ferry', 4, true]]);
  expect((await lineup(channels, 'now'))?.slice(0, 2)).toEqual(['The Quarry', 'Frost Line']);
  expect((await lineup(channels, `like:${id('Night Ferry')}`))?.toSorted()).toEqual(['Cold Pier', 'Copper Wire', 'Glass Harbor', 'Low Tide']);
  library.setHidden(id('Cold Pier'), true);
  expect((await channels.list()).map((c) => c.channel.title)).toEqual(['Now watching']);
});

it('makes one like a show that is in progress', async () => {
  const { channels, library } = await service(async () => ['Low Tide', 'Cold Pier', 'Glass Harbor', 'Copper Wire'].map(id));
  await library.setPlayed(id('Arrival'), true);
  expect((await channels.list()).map((c) => c.channel.title)).toEqual(['Now watching', 'More like Hollow Pines']);
});

it('goes by shared genres while the index is not ready', async () => {
  const { channels, library } = await service(() => Promise.reject(new Error('not running')));
  await library.setPlayed(id('Night Ferry'), true);
  const titles = await lineup(channels, `like:${id('Night Ferry')}`);
  expect(titles).toContain('Cold Pier');
  expect(titles).not.toContain('Night Ferry');
});
