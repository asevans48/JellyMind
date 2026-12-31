import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, LIBRARY, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { fingerprint, indexPages } from '@jellymind/sync';
import { afterTitle, LibraryService, Overlay, WatchLater } from '@jellymind/viewer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonFile } from '../src/main/store-file.ts';

let mock: MockJellyfin;
let file: string;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
  await assertMock(mock.url);
  file = join(mkdtempSync(join(tmpdir(), 'jellymind-')), 'changes.json');
});
afterEach(() => mock.stop());

const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
/** As the desktop fills its index. */
const indexItems = (lib: LibraryService) => indexPages(reader, lib.indexed.libraries, lib.indexed.collections);
let reader: JellyfinClient;
async function service(readOnly: boolean) {
  const client = new JellyfinClient(
    { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly, allowTranscode: false, allowSignIn: false },
    { deviceId: 't', deviceName: 't', version: '0' },
  );
  await client.connect();
  reader = client;
  const library = new LibraryService(client, { marks: new Overlay(new JsonFile(file)), later: new WatchLater(new JsonFile(`${file}.later`)) });
  await library.load();
  return library;
}

describe.each([['kept on this device', true], ['sent to the server', false]])('changes %s', (_, readOnly) => {
  it('moves a movie through Finish watching', async () => {
    const lib = await service(readOnly);
    await lib.record(id('Night Ferry'), 3000, 6720, 'start');
    await lib.record(id('Night Ferry'), 3000, 6720, 'tick');
    expect((await lib.view()).finish).toMatchObject([{ title: 'Night Ferry', position: 3000 }]);
    await lib.record(id('Night Ferry'), 6600, 6720, 'stop');
    const after = await lib.view();
    expect(after.finish).toEqual([]);
    expect(after.titles.find((t) => t.title === 'Night Ferry')?.played).toBe(true);
    expect(mock.writes.length).toBe(readOnly ? 0 : 3);
  });

  it('takes a movie off Finish watching without marking it watched', async () => {
    const lib = await service(readOnly);
    await lib.record(id('Night Ferry'), 3000, 6720, 'stop');
    await lib.clearPosition(id('Night Ferry'));
    const after = await lib.view();
    expect(after.finish).toEqual([]);
    expect(after.titles.find((t) => t.title === 'Night Ferry')).toMatchObject({ played: false, position: 0 });
  });

  it('moves a series to its next episode', async () => {
    const lib = await service(readOnly);
    expect((await lib.view()).next).toEqual([]);
    await lib.setPlayed(id('Arrival'), true);
    expect((await lib.view()).next.map((c) => c.title)).toEqual(['The Quarry']);
    await lib.setPlayed(id('The Quarry'), true);
    expect((await lib.view()).next.map((c) => c.title)).toEqual(['Frost Line']);
    await lib.setPlayed(id('Frost Line'), true);
    expect((await lib.view()).next).toEqual([]);
  });

  it('marks a whole series watched', async () => {
    const lib = await service(readOnly);
    await lib.setPlayed(id('Hollow Pines'), true);
    const d = await lib.details(id('Hollow Pines'));
    expect(d.card.played).toBe(true);
    expect(d.episodes.every((e) => e.played)).toBe(true);
  });

  it('clears history: the mark, the place and the date, but not what is saved', async () => {
    const lib = await service(readOnly);
    await lib.setPlayed(id('Low Tide'), true);
    await lib.setFavourite(id('Low Tide'), true);
    await lib.setPlayed(id('Cold Pier'), true);
    await lib.record(id('Night Ferry'), 3000, 6720, 'stop');
    await lib.setPlayed(id('Arrival'), true);
    await lib.record(id('The Quarry'), 900, 2880, 'stop');
    const sent = mock.writes.length;
    expect(await lib.clearHistory(['Low Tide', 'Night Ferry', 'Hollow Pines'].map(id))).toBe(3);
    const after = await lib.view();
    expect([after.finish, after.next]).toEqual([[], []]);
    const tide = after.titles.find((t) => t.title === 'Low Tide');
    expect(tide).toMatchObject({ played: false, position: 0, favourite: true });
    expect(tide?.lastPlayed).toBeUndefined();
    expect(after.titles.filter((t) => t.played).map((t) => t.title)).toEqual(['Cold Pier']);
    expect((await lib.details(id('Hollow Pines'))).episodes.some((e) => e.played || e.position)).toBe(false);
    expect(mock.writes.slice(sent).map((w) => w.route)).toEqual(readOnly ? [] : Array(3).fill('DELETE /UserPlayedItems/{itemId}'));
    // Watching again starts a new history.
    await lib.setPlayed(id('Arrival'), true);
    expect((await lib.view()).next.map((c) => c.title)).toEqual(['The Quarry']);
  });

  it('keeps a queue of movies, shows and episodes, and takes off what is finished', async () => {
    const lib = await service(readOnly);
    const queue = async (l = lib) => (await l.view()).later.map((x) => [x.card.title, x.ids.length]);
    for (const t of ['Low Tide', 'Hollow Pines', 'Static', 'Cold Pier']) await lib.setLater(id(t), true);
    expect(await queue()).toEqual([['Low Tide', 1], ['Hollow Pines', 3], ['Static', 1], ['Cold Pier', 1]]);
    expect(lib.titles().filter((c) => c.later).map((c) => c.title).toSorted()).toEqual(['Cold Pier', 'Hollow Pines', 'Low Tide']);
    expect(mock.writes).toEqual([]);
    // Part way through is not finished.
    expect(await lib.record(id('Low Tide'), 3000, 6240, 'stop')).toBe(false);
    expect(await lib.record(id('Arrival'), 2800, 2880, 'stop')).toBe(true);
    expect(await queue()).toEqual([['Low Tide', 1], ['Hollow Pines', 2], ['Static', 1], ['Cold Pier', 1]]);
    await lib.record(id('Low Tide'), 6200, 6240, 'stop');
    await lib.setPlayed(id('Static'), true);
    await lib.setPlayed(id('The Quarry'), true);
    await lib.setPlayed(id('Frost Line'), true);
    expect(await queue()).toEqual([['Cold Pier', 1]]);
    await lib.setLater(id('Night Ferry'), true, 0);
    // The same after a restart.
    const again = await service(readOnly);
    expect(await queue(again)).toEqual([['Night Ferry', 1], ['Cold Pier', 1]]);
    await again.setLater(id('Night Ferry'), false);
    expect(await queue(again)).toEqual([['Cold Pier', 1]]);
  });

  it('queues what was watched before, until it is watched again', async () => {
    const lib = await service(readOnly);
    await lib.setPlayed(id('Low Tide'), true);
    await lib.setPlayed(id('Hollow Pines'), true);
    await lib.setLater(id('Low Tide'), true);
    await lib.setLater(id('Hollow Pines'), true);
    const queue = async () => (await lib.view()).later.map((x) => [x.card.title, x.next?.title]);
    expect(await queue()).toEqual([['Low Tide', undefined], ['Hollow Pines', 'Arrival']]);
    await lib.record(id('Low Tide'), 100, 6240, 'tick');
    await lib.record(id('Arrival'), 2800, 2880, 'stop');
    expect(await queue()).toEqual([['Low Tide', undefined], ['Hollow Pines', 'The Quarry']]);
    await lib.record(id('Low Tide'), 6200, 6240, 'stop');
    await lib.record(id('The Quarry'), 2800, 2880, 'stop');
    await lib.record(id('Frost Line'), 2800, 2880, 'stop');
    expect(await queue()).toEqual([]);
  });

  it('saves a title', async () => {
    const lib = await service(readOnly);
    await lib.setFavourite(id('Low Tide'), true);
    expect((await lib.view()).titles.filter((t) => t.favourite).map((t) => t.title)).toEqual(['Low Tide']);
  });
});

it('says how many were cleared when the server refuses one', async () => {
  const lib = await service(false);
  await lib.setPlayed(id('Low Tide'), true);
  const gone = 'f'.repeat(32);
  expect(await lib.clearHistory([id('Low Tide'), gone, id('Cold Pier')])).toBe(1);
  expect((await lib.view()).titles.some((t) => t.played)).toBe(false);
  await expect(lib.clearHistory([gone])).rejects.toThrow();
});

it('takes over new, changed and deleted titles when it reads again', async () => {
  const lib = await service(false);
  await lib.setLater(id('Night Ferry'), true);
  await lib.setLater(id('Low Tide'), true);
  await lib.details(id('Hollow Pines'));
  const at = (title: string) => mock.titles.findIndex((t) => t.Name === title);
  const ferry = mock.titles[at('Night Ferry')];
  if (!ferry) throw new Error('missing');
  mock.titles.push({ ...ferry, Id: 'f'.repeat(32), Name: 'Brand New' });
  mock.titles.splice(at('Low Tide'), 1);
  mock.titles.splice(at('Frost Line'), 1);
  ferry.Name = 'Day Ferry';
  delete ferry.CommunityRating;
  delete ferry.Overview;
  await lib.load();
  const view = await lib.view();
  const names = view.titles.map((t) => t.title);
  expect(names).toEqual(expect.arrayContaining(['Brand New', 'Day Ferry']));
  expect(names).not.toContain('Low Tide');
  expect(names).not.toContain('Night Ferry');
  expect(view.titles.find((t) => t.title === 'Day Ferry')).toMatchObject({ rating: undefined, overview: '' });
  expect(view.later.map((l) => l.card.title)).toEqual(['Day Ferry']);
  expect(lib.known(id('Low Tide'))).toBeUndefined();
  expect(lib.known(id('Frost Line'))).toBeUndefined();
});

it('keeps what it knows when the server cannot be read', async () => {
  const lib = await service(false);
  await mock.stop();
  await expect(lib.load()).rejects.toThrow();
  expect(lib.titles()).toHaveLength(20);
  expect(lib.known(id('Low Tide'))?.title).toBe('Low Tide');
});

it('has a fingerprint that changes with any title, and only then', async () => {
  const client = new JellyfinClient(
    { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false },
    { deviceId: 't', deviceName: 't', version: '0' },
  );
  await client.connect();
  const seen = [await fingerprint(client)];
  expect(await fingerprint(client)).toBe(seen[0]);
  const episode = mock.titles.find((t) => t.Name === 'Thaw');
  if (episode) episode.Overview = 'Rewritten.';
  seen.push(await fingerprint(client));
  mock.titles.pop();
  seen.push(await fingerprint(client));
  expect(new Set(seen).size).toBe(3);
});

it('remembers local changes after a restart, and forgets them when cleared', async () => {
  await (await service(true)).setFavourite(id('Low Tide'), true);
  const again = await service(true);
  expect((await again.view()).titles.some((t) => t.favourite)).toBe(true);
  again.clearLocalChanges();
  expect((await again.view()).titles.some((t) => t.favourite)).toBe(false);
  expect(mock.writes).toEqual([]);
});

it('shows collections and this user\'s playlists, with the Smart mark taken off the name', async () => {
  const { lists } = await (await service(true)).view();
  expect(lists.map((l) => [l.kind, l.title, l.smart, l.items.length])).toEqual([
    ['collection', 'Lost at Sea', false, 4], ['collection', 'Deep Space', true, 3], ['playlist', 'Friday Night', true, 4],
  ]);
});

describe('titles under more than one genre', () => {
  const sun = async (lib: LibraryService) => (await lib.view()).titles.find((t) => t.title === 'Second Sun');
  it('adds what a tag names to what the server lists', async () => {
    const lib = await service(true);
    expect(await sun(lib)).toMatchObject({ genres: ['Sci-fi', 'Adventure', 'Western'], matched: ['Western'] });
    expect((await lib.view()).titles.find((t) => t.title === 'Late Shift')?.matched).toBeUndefined();
    const items = [];
    for await (const page of indexItems(lib)) items.push(...page);
    expect(items.find((i) => i.title === 'Second Sun')).toMatchObject({ genres: ['Sci-fi', 'Adventure', 'Western'], matched: ['Western'] });
  });
  it('adds what the index matched, once', async () => {
    const lib = await service(true);
    expect(lib.setMatched({ [id('Second Sun')]: ['Western', 'Drama', 'Sci-fi'] })).toBe(true);
    expect(await sun(lib)).toMatchObject({ genres: ['Sci-fi', 'Adventure', 'Western', 'Drama'], matched: ['Western', 'Drama'] });
    expect(lib.setMatched({ [id('Second Sun')]: ['Western', 'Drama'] })).toBe(false);
    expect(mock.writes).toEqual([]);
  });
});

describe('genres the viewer changed', () => {
  const sun = async (lib: LibraryService) => (await lib.view()).titles.find((t) => t.title === 'Second Sun');
  const second = id('Second Sun');
  it('wins over the server, tags and the index, now and later', async () => {
    const lib = await service(true);
    await lib.setGenre(second, 'Western', false);
    await lib.setGenre(second, 'Adventure', false);
    await lib.setGenre(second, 'Comedy', true);
    const change = { added: ['Comedy'], removed: ['Western', 'Adventure'] };
    expect(await sun(lib)).toMatchObject({ genres: ['Sci-fi', 'Comedy'], byHand: change });
    lib.setMatched({ [second]: ['Western', 'Drama', 'Adventure'] });
    expect(await sun(lib)).toMatchObject({ genres: ['Sci-fi', 'Drama', 'Comedy'], matched: ['Drama'], byHand: change });
    lib.setMatched({});
    await lib.load();
    expect(await sun(lib)).toMatchObject({ genres: ['Sci-fi', 'Comedy'], byHand: change });
    // Jellyfin hears nothing of it.
    expect(mock.writes).toEqual([]);
  });
  it('is put back step by step, for one title or for all', async () => {
    const lib = await service(true);
    const before = (await sun(lib))?.genres;
    await lib.setGenre(second, 'Western', false);
    await lib.setGenre(second, 'Western', true);
    expect((await sun(lib))?.genres).toEqual(before);
    expect((await sun(lib))?.byHand).toBeUndefined();
    await lib.setGenre(second, 'Comedy', true);
    await lib.setGenre(id('Low Tide'), 'Comedy', true);
    await lib.setGenres(second, undefined);
    expect((await sun(lib))?.genres).toEqual(before);
    await lib.clearGenres();
    expect((await lib.view()).titles.some((t) => t.byHand)).toBe(false);
  });
  it('takes only a genre that the library has', async () => {
    const lib = await service(true);
    await expect(lib.setGenre(second, 'Polka', true)).rejects.toThrow('Your library has no genre “Polka”');
    expect((await sun(lib))?.byHand).toBeUndefined();
  });
  it('sends nothing to a server that may be written to either, and leaves the index alone', async () => {
    const lib = await service(false);
    await lib.setGenre(second, 'Comedy', true);
    await lib.setGenre(second, 'Western', false);
    const items = [];
    for await (const page of indexItems(lib)) items.push(...page);
    expect(items.find((i) => i.title === 'Second Sun')).toMatchObject({ genres: ['Sci-fi', 'Adventure', 'Western'] });
    expect(mock.writes).toEqual([]);
  });
});

describe('what goes into the index', () => {
  it('is every movie, series and episode, with nothing about the viewer', async () => {
    const lib = await service(true);
    await lib.setFavourite(id('Low Tide'), true);
    const items = [];
    for await (const page of indexItems(lib)) items.push(...page);
    expect(items.map((i) => i.id).toSorted()).toEqual(LIBRARY.map((i) => i.Id).toSorted());
    const tide = items.find((i) => i.title === 'Low Tide');
    expect(tide).toMatchObject({ type: 'Movie', year: 2020, people: expect.arrayContaining(['Ivo Harrow']), genres: ['Thriller'] });
    expect(tide?.collections).toHaveLength(1);
    expect(JSON.stringify(items)).not.toMatch(/favou?rite|played|position/i);
    expect(items.at(-1)).toMatchObject({ type: 'Episode', seriesTitle: 'Signal North', season: 1 });
  });
});

describe('what starts after a title is over', () => {
  const none = async (): Promise<string[]> => [];
  const failing = () => Promise.reject(new Error('not running'));
  it('is the most similar movie not yet watched', async () => {
    const lib = await service(true);
    const similar = async () => [id('Hollow Pines'), id('Night Ferry'), id('Cold Pier'), id('Glass Harbor')];
    expect((await afterTitle(lib, similar, id('Low Tide')))?.title).toBe('Night Ferry');
    await lib.setPlayed(id('Night Ferry'), true);
    lib.setHidden(id('Cold Pier'), true);
    expect((await afterTitle(lib, similar, id('Low Tide')))?.title).toBe('Glass Harbor');
  });
  it('is the first unwatched episode of a similar show', async () => {
    const lib = await service(true);
    const similar = async () => [id('Night Ferry'), id('Signal North')];
    await lib.setPlayed(id('Icebound'), true);
    expect(await afterTitle(lib, similar, id('Frost Line'))).toMatchObject({ title: 'Static', seriesTitle: 'Signal North' });
  });
  it('falls back to shared genres without the index, and to nothing when nothing fits', async () => {
    const lib = await service(true);
    const next = await afterTitle(lib, failing, id('Low Tide'));
    expect(next?.type).toBe('Movie');
    expect(next?.genres).toContain('Thriller');
    expect(await afterTitle(lib, none, id('Frost Line'))).toBeUndefined();
  });
});
