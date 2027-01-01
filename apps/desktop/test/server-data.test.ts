import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Desk } from '@jellymind/agents';
import { FakeEmbedder } from '@jellymind/ai';
import { START } from '@jellymind/app-logic';
import { loadConfig } from '@jellymind/contracts';
import { JellyfinClient } from '@jellymind/jellyfin';
import { LIBRARY, MOCK_API_KEY, MOCK_CHILD, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { ChannelService, keepAs, LibraryService, onDevice, ServerData, type ViewerData } from '@jellymind/viewer';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../../server/src/run.ts';
import { openDesk } from '../src/main/desk.ts';
import { JsonFile } from '../src/main/store-file.ts';

let mock: MockJellyfin;
let server: Running;
let folder: string;
const id = (title: string) => LIBRARY.find((i) => i.Name === title)?.Id ?? '';
beforeAll(async () => {
  mock = await new MockJellyfin().start();
  server = await run({
    config: loadConfig({ JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' }),
    host: '127.0.0.1', port: 0, file: ':memory:', vendor: '', builtIn: async () => new FakeEmbedder(), store: await PostgresStore.open({ db: await pglite() }),
  });
  await server.synced;
});
afterAll(async () => {
  await server.close();
  await mock.stop();
});
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'jellymind-'));
});

/** A device of a viewer. Its files and its copy are named after it, so the same name is the same device started again. */
async function device(name: string, as = MOCK_USER, options: { url?: string; readOnly?: boolean } = {}) {
  const client = new JellyfinClient({ url: mock.url, readOnly: false, allowTranscode: false, allowSignIn: true }, { deviceId: name, deviceName: name, version: '0' });
  await client.signIn(as.username, as.password);
  Object.assign(client.mode, { readOnly: options.readOnly ?? true });
  const files = onDevice((what) => new JsonFile(join(folder, `${name}-${what}.json`)));
  const data = new ServerData({ ask: keepAs(options.url ?? server.url, { token: client.accessToken, userId: client.userId }), local: files, file: new JsonFile(join(folder, `${name}-copy.json`)) });
  const library = new LibraryService(client, data);
  return { files, data, library, channels: new ChannelService(library, data.channels, async () => undefined) };
}
const queue = (d: ViewerData) => d.later.all().map((e) => e.id);
const AWAY = 'http://127.0.0.1:1';

it('keeps what a channel leaves out, also with a server that does not know of it', async () => {
  const draft = { title: 'Laughs', seed: 4, rules: { genres: ['Comedy'] }, notGenres: ['Animation'] };
  const one = await device('out');
  await one.data.refresh();
  const made = await one.data.channels.put(draft);
  const two = await device('out-2');
  await two.data.refresh();
  expect(two.data.channels.all()).toEqual([{ ...draft, id: made }]);
  await two.data.channels.delete(made);

  // A server from before: it has no such route, and drops what it does not know.
  const files = onDevice((what) => new JsonFile(join(folder, `before-${what}.json`)));
  const own = await files.channels.put(draft);
  const real = keepAs(server.url, { token: await signIn(), userId: '' });
  const ask: typeof real = (method, route, body, ...more) => {
    if (route === 'channels/save-leaving-out') return real(method, 'channels/no-such-route', body, ...more);
    return real(method, route, body && JSON.parse(JSON.stringify(body, (key, value: unknown) => (key === 'notGenres' ? undefined : value))), ...more);
  };
  const data = new ServerData({ ask, local: files, file: new JsonFile(join(folder, 'before-copy.json')) });
  await data.refresh();
  // The channel of this device still leaves it out here, and a new one is not kept by halves.
  expect(data.channels.all()).toEqual([{ ...draft, id: own }]);
  await expect(data.channels.put({ ...draft, title: 'More' })).rejects.toThrow('older version');
  await data.refresh();
  expect(data.channels.all()).toHaveLength(1);
  await data.channels.delete(own);
});

it('takes over the files of a device once, and leaves them as they are', async () => {
  const files = onDevice((what) => new JsonFile(join(folder, `old-${what}.json`)));
  await files.ratings.set(id('Night Ferry'), 2);
  await files.hidden.change(id('Low Tide'), { hidden: true });
  await files.genres.set(id('Second Sun'), { added: ['Comedy'], removed: ['Western'] });
  await files.hidden.change(id('Cold Pier'), { hidden: false });
  await files.marks.change(id('Icebound'), { played: true, position: 0, seriesId: id('Signal North') });
  await files.marks.change(id('Kite Season'), { favourite: true });
  for (const title of ['Second Sun', 'Raincheck', 'Late Shift']) await files.later.put({ id: id(title) }, 0);
  const list = await files.lists.put({ kind: 'playlist', title: 'Two', items: [id('Raincheck'), id('Second Sun'), id('Raincheck')] });
  const channel = await files.channels.put({ title: 'Short', seed: 4, rules: { runtimes: [90, Infinity, null] } });
  await files.channels.setPlace(channel, { ...START, round: 2, at: '2026-01-01T00:00:00.000Z' });
  const before = readFileSync(join(folder, 'old-changes.json'), 'utf8');

  const old = await device('old');
  await old.data.refresh();
  const other = await device('new');
  expect(await other.data.refresh()).toBe('lists');
  for (const d of [old.data, other.data]) {
    expect(d.ratings.all()).toEqual([[id('Night Ferry'), 2]]);
    expect(d.hidden.all().map(([x]) => x)).toEqual([id('Low Tide')]);
    expect(d.genres.all()).toEqual([[id('Second Sun'), { added: ['Comedy'], removed: ['Western'] }]]);
    expect(d.marks.get(id('Icebound'))).toEqual({ ...files.marks.get(id('Icebound')) });
    expect(d.marks.get(id('Kite Season'))).toMatchObject({ favourite: true });
    expect(queue(d)).toEqual(['Late Shift', 'Raincheck', 'Second Sun'].map(id));
    expect(d.lists.all()).toEqual(files.lists.all());
    expect(d.channels.all()).toEqual(files.channels.all());
    expect(d.channels.place(channel)).toMatchObject({ round: 2 });
  }
  expect(readFileSync(join(folder, 'old-changes.json'), 'utf8')).toBe(before);

  // Deleted on one device, it does not come back from the files of the other, or of a third with the same ones.
  await other.data.ratings.set(id('Night Ferry'), undefined);
  await other.data.lists.delete(list);
  await other.data.channels.delete(channel);
  const again = await device('old');
  await again.data.refresh();
  const third = new ServerData({ ask: keepAs(server.url, { token: await signIn(), userId: '' }), local: files, file: new JsonFile(join(folder, 'third.json')) });
  await third.refresh();
  for (const d of [again.data, third]) {
    expect(d.ratings.all()).toEqual([]);
    expect(d.lists.all()).toEqual([]);
    expect(d.channels.all()).toEqual([]);
  }
  expect(files.lists.all()).toHaveLength(1);
  await third.later.remove(queue(third));
  await third.marks.clear();
  await third.hidden.clear();
  await third.genres.clear();
});
async function signIn(): Promise<string> {
  const client = new JellyfinClient({ url: mock.url, readOnly: false, allowTranscode: false, allowSignIn: true }, { deviceId: 'x', deviceName: 'x', version: '0' });
  await client.signIn(MOCK_USER.username, MOCK_USER.password);
  return client.accessToken;
}

it('keeps what two devices do at once, title by title', async () => {
  const [a, b] = [await device('a'), await device('b')];
  await Promise.all([a.data.refresh(), b.data.refresh()]);
  const [one, two, three, four] = ['The Long Orbit', 'Second Sun', 'Raincheck', 'Late Shift'].map(id) as [string, string, string, string];
  await a.data.later.put({ id: one });
  await a.data.later.put({ id: two });
  // b has not seen those.
  await b.data.later.put({ id: three });
  await a.data.later.put({ id: four }, 1);
  await a.data.refresh();
  expect(await b.data.refresh()).toBe('other');
  for (const d of [a, b]) expect(queue(d.data)).toEqual([one, four, two, three]);
  expect(await b.data.refresh()).toBeUndefined();
  await b.data.later.put({ id: two }, 0);
  await a.data.later.remove([one, 'f'.repeat(32)]);
  await Promise.all([a.data.refresh(), b.data.refresh()]);
  for (const d of [a, b]) expect(queue(d.data)).toEqual([two, four, three]);
  // Watching and saving the same title do not undo each other.
  await a.data.marks.change(one, { favourite: true });
  await b.data.marks.change(one, { position: 300 });
  await b.data.marks.change(one, { played: true, position: 0 });
  await Promise.all([a.data.refresh(), b.data.refresh()]);
  for (const d of [a, b]) expect(d.data.marks.get(one)).toMatchObject({ favourite: true, played: true, position: 0 });
  await a.data.later.remove(queue(a.data));
  await a.data.marks.clear();
  await b.data.refresh();
  expect(b.data.marks.all()).toEqual([]);
});

it('shows what it had last when the server is away, and says that a change was not saved', async () => {
  const near = await device('d');
  await near.data.refresh();
  await near.data.ratings.set(id('Second Sun'), 4);
  const away = await device('d', MOCK_USER, { url: AWAY });
  await expect(away.data.refresh()).rejects.toThrow('The JellyMind server could not be reached');
  expect(away.data.ratings.get(id('Second Sun'))).toBe(4);
  await away.library.load();
  expect((await away.library.view()).titles.find((t) => t.title === 'Second Sun')).toMatchObject({ mine: 4 });
  const lost = 'The JellyMind server could not be reached, so that was not saved';
  await expect(away.library.setRating(id('Second Sun'), 1)).rejects.toThrow(lost);
  await expect(away.library.setHidden(id('Second Sun'), true)).rejects.toThrow(lost);
  await expect(away.library.setGenre(id('Second Sun'), 'Comedy', true)).rejects.toThrow(lost);
  await expect(away.library.setPlayed(id('Second Sun'), true)).rejects.toThrow(lost);
  await expect(away.channels.save({ title: 'x', seed: 1, items: [id('Second Sun')] })).rejects.toThrow(lost);
  expect(away.data.ratings.get(id('Second Sun'))).toBe(4);
  expect(away.data.marks.all()).toEqual([]);
  // One that never reached it shows its own files until then.
  const files = onDevice((what) => new JsonFile(join(folder, `e-${what}.json`)));
  await files.ratings.set(id('Raincheck'), 3);
  const never = await device('e', MOCK_USER, { url: AWAY });
  await expect(never.data.refresh()).rejects.toThrow();
  expect(never.data.ratings.get(id('Raincheck'))).toBe(3);
  await near.data.ratings.set(id('Second Sun'), undefined);
});

it('shows the genres a viewer changed on their other devices, and to nobody else', async () => {
  const [one, two, child] = [await device('genres-1'), await device('genres-2'), await device('genres-child', MOCK_CHILD)];
  for (const d of [one, two, child]) {
    await d.data.refresh();
    await d.library.load();
  }
  const kite = async (d: typeof one) => (await d.library.view()).titles.find((t) => t.title === 'Kite Season');
  const before = (await kite(child))?.genres;
  await one.library.setGenre(id('Kite Season'), 'Western', true);
  for (const d of [two, child]) await d.data.refresh();
  expect(await kite(two)).toMatchObject({ genres: expect.arrayContaining(['Western']) as unknown, byHand: { added: ['Western'], removed: [] } });
  expect((await kite(child))?.genres).toEqual(before);
  await two.library.clearGenres();
  await one.data.refresh();
  expect((await kite(one))?.byHand).toBeUndefined();
});

it('gives every viewer their own place on a channel for everyone', async () => {
  const maker = await device('maker');
  await maker.data.refresh();
  await maker.library.load();
  const made = await maker.channels.save({ title: 'Evening', seed: 1, items: ['Night Ferry', 'Kite Season', 'Second Sun'].map(id) }, true);
  const child = await device('child', MOCK_CHILD);
  await child.data.refresh();
  await child.library.load();
  expect((await child.channels.list()).find((c) => c.channel.id === made)).toMatchObject({ shared: true, locked: true, count: 2 });
  expect((await child.channels.page(made))?.lineup.some((e) => e.title === 'Night Ferry')).toBe(false);
  await expect(child.channels.save({ title: 'Mine', seed: 1, id: made, items: [id('Kite Season')] })).rejects.toThrow('Only whoever made this channel');
  await expect(child.channels.remove(made)).rejects.toThrow('Only whoever made this channel');

  const first = async (d: typeof maker) => (await d.channels.page(made, 1))?.lineup[0]?.title;
  const was = await first(maker);
  const theirs = (await child.channels.page(made, 1))?.lineup[0];
  await child.channels.started({ id: made, round: 0 }, theirs?.id ?? '');
  await child.channels.finished(made, theirs?.id ?? '');
  expect(await first(child)).not.toBe(theirs?.title);
  await maker.data.refresh();
  expect(await first(maker)).toBe(was);
  // Another device of the child goes on from there. Only looking at a channel moves nothing.
  const tablet = await device('tablet', MOCK_CHILD);
  await tablet.data.refresh();
  await tablet.library.load();
  expect(await first(tablet)).toBe(await first(child));
  expect(await child.data.refresh()).toBeUndefined();

  // Taken back, and deleted.
  await maker.channels.save({ title: 'Evening', seed: 1, id: made, items: [id('Second Sun')] }, false);
  await child.data.refresh();
  expect(await child.channels.page(made)).toBeUndefined();
  await maker.channels.remove(made);
  expect(await maker.channels.page(made)).toBeUndefined();
});

it('renames and deletes a channel from the console, for every device, and only for who may', async () => {
  const chat = ({ library, channels }: Awaited<ReturnType<typeof device>>) => {
    const desk = openDesk({
      library, channels, mind: () => { throw new Error('not needed'); }, llm: () => undefined, file: new JsonFile<Desk>(undefined), changed: () => {}, listsChanged: () => {}, explain: (e) => (e as Error).message,
    });
    return { desk, tell: async (text: string) => {
      const task = desk.start(text);
      await desk.idle();
      desk.approve(task);
      await desk.idle();
      return desk.view().tasks.find((t) => t.id === task);
    } };
  };
  const [maker, other, child] = [await device('chat'), await device('chat-2'), await device('chat-child', MOCK_CHILD)];
  for (const d of [maker, other, child]) {
    await d.data.refresh();
    await d.library.load();
  }
  const made = await maker.channels.save({ title: 'Evening', seed: 1, items: ['Night Ferry', 'Kite Season'].map(id) }, true);
  const mine = await maker.channels.save({ title: 'Quiet', seed: 2, items: [id('Night Ferry')] });
  const { desk, tell } = chat(maker);
  const seen = async (d: typeof maker, channel: string) => {
    await d.data.refresh();
    return d.channels.kept().find((c) => c.id === channel);
  };
  expect((await tell('rename the evening channel to Night in'))?.state).toBe('done');
  expect(await seen(other, made)).toMatchObject({ title: 'Night in', shared: true });
  expect(await seen(child, made)).toMatchObject({ title: 'Night in', locked: true });
  // One title off it, for everyone, and on it again.
  expect((await tell('take Kite Season off the night in channel'))?.state).toBe('done');
  await child.data.refresh();
  expect(child.channels.one(made)).toMatchObject({ without: [id('Kite Season')] });
  const no = await chat(child).tell('put Kite Season back on the night in channel');
  expect(no).toMatchObject({ state: 'failed' });
  expect(no?.log.at(-1)?.text).toContain('Only whoever made it, or an administrator');
  await tell('put Kite Season back on the night in channel');
  await other.data.refresh();
  expect(other.channels.one(made)?.without ?? []).toEqual([]);
  const refused = await chat(child).tell('delete the night in channel');
  expect(refused).toMatchObject({ state: 'failed' });
  expect(refused?.log.at(-1)?.text).toContain('Only whoever made it, or an administrator');

  // Those for everyone stay when all of one's own go.
  await tell('delete all my channels');
  expect(await seen(other, mine)).toBeUndefined();
  expect(await seen(other, made)).toBeDefined();
  const task = await tell('delete the night in channel');
  expect([await seen(other, made), await seen(child, made)]).toEqual([undefined, undefined]);
  await desk.undo(task?.id ?? '');
  expect(await seen(other, made)).toMatchObject({ title: 'Night in', shared: true });
  expect(await seen(child, made)).toMatchObject({ title: 'Night in', locked: true });
  await maker.channels.remove(made);
});

it('never writes to Jellyfin for any of it', () => {
  expect(mock.writes.filter((w) => w.route !== 'POST /Users/AuthenticateByName')).toEqual([]);
});
