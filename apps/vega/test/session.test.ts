/** From the address to a library on the screen, against a mock Jellyfin and a real JellyMind server in this process. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeEmbedder } from '@jellymind/ai';
import type { Card, ChannelDraft } from '@jellymind/app-logic';
import { loadConfig } from '@jellymind/contracts';
import { CLIPS, MOCK_API_KEY, MOCK_USER, MockJellyfin, USER_ID } from '@jellymind/jellyfin-mock';
import type { FilePlan } from '@jellymind/jellyfin';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../../server/src/run.ts';
import { Keep } from '../src/logic/keep.ts';
import { withoutQuotes } from '../src/logic/film.ts';
import { explain } from '../src/logic/problems.ts';
import { Session, type State } from '../src/logic/session.ts';
import type { Viewer } from '../src/logic/viewer.ts';

let mock: MockJellyfin;
let server: Running;
let open: { session: Session; keep: Keep }[] = [];
let others: Server[] = [];
/** What the television has kept. */
let disk: Map<string, string>;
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
  disk = new Map();
  mock.quickConnect = true;
});
afterEach(async () => {
  for (const { session } of open) {
    const s = session.state();
    if (s.phase === 'ready') s.viewer.close();
    session.otherServer();
  }
  open = [];
  for (const o of others) o.close();
  others = [];
});

/** The app, started on that television. */
async function app(retryMs = 60_000): Promise<Session> {
  const keep = new Keep({ getItem: async (k) => disk.get(k) ?? null, setItem: async (k, v) => void disk.set(k, v), removeItem: async (k) => void disk.delete(k) });
  const session = new Session({ keep, version: '0', everyMs: 10, retryMs });
  open.push({ session, keep });
  await session.start();
  return session;
}
const settled = () => open.at(-1)?.keep.settled();
const until = <P extends State['phase']>(s: Session, phase: P, also: (state: Extract<State, { phase: P }>) => boolean = () => true) => vi.waitFor(() => {
  const now = s.state();
  if (now.phase !== phase || !also(now as never)) throw new Error(`It is ${JSON.stringify(now.phase === 'ready' ? 'ready' : now)}`);
  return now as Extract<State, { phase: P }>;
}, 5000);
const approve = (s: Session) => until(s, 'sign-in', ({ quick }) => quick.state === 'code').then(({ quick }) => mock.approveQuickConnect(quick.state === 'code' ? quick.code : ''));
async function signedIn(readOnly = true): Promise<{ session: Session; viewer: Viewer }> {
  const session = await app();
  await session.connect(server.url);
  session.setReadOnly(readOnly);
  await session.signIn(MOCK_USER.username, MOCK_USER.password);
  return { session, viewer: (await until(session, 'ready')).viewer };
}
const answering = async (status: number, body: string): Promise<string> => {
  const s = createServer((_, res) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(body)).listen(0, '127.0.0.1');
  others.push(s);
  await new Promise((r) => s.once('listening', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const changesSince = (n: number) => mock.writes.slice(n).map((w) => w.route).filter((r) => !/Authenticate|QuickConnect/.test(r));

it('signs in with a code, and is still signed in at the next start', async () => {
  const session = await app();
  expect(session.state()).toMatchObject({ phase: 'connect', address: '' });
  await session.connect(server.url);
  expect(session.state()).toMatchObject({ phase: 'sign-in', readOnly: true, server: { url: server.url, jellyfin: { id: 'mock' } } });
  await approve(session);
  const { viewer } = await until(session, 'ready');
  expect(viewer.readOnly).toBe(true);
  expect(viewer.name).toBe(MOCK_USER.username);
  expect(viewer.home().rows.length).toBeGreaterThan(2);
  expect(viewer.problem).toBeUndefined();
  await settled();

  const asked = mock.requests.length;
  const again = await app();
  expect(again.state().phase).toBe('ready');
  expect(mock.requests.slice(asked).some((r) => /Authenticate|QuickConnect/.test(r.route))).toBe(false);
});
it('signs in with a name and a password, which is kept nowhere', async () => {
  const session = await app();
  await session.connect(server.url);
  await session.signIn('  ', '');
  expect(session.state()).toMatchObject({ phase: 'sign-in', problem: 'Fill in your name first' });
  await session.signIn(MOCK_USER.username, 'not-this-one');
  expect(session.state()).toMatchObject({ phase: 'sign-in', busy: false, problem: 'Jellyfin did not accept that name and password' });
  await session.signIn(MOCK_USER.username, MOCK_USER.password);
  await until(session, 'ready');
  await settled();
  expect([...disk.values()].join()).not.toContain('not-this-one');
  expect(JSON.parse(disk.get('connection') ?? '{}')).toEqual({ server: expect.anything(), userId: expect.any(String), username: MOCK_USER.username, token: expect.any(String), readOnly: true });
});
it('says so when Quick Connect is turned off, and the password still works', async () => {
  mock.quickConnect = false;
  const session = await app();
  await session.connect(server.url);
  const { quick } = await until(session, 'sign-in', (s) => s.quick.state === 'failed');
  expect(quick).toMatchObject({ problem: expect.stringContaining('turned off') });
  mock.quickConnect = true;
  void session.askForCode();
  await approve(session);
  await until(session, 'ready');
});
it('says what is wrong with an address', async () => {
  const session = await app();
  const tried = async (address: string) => {
    await session.connect(address);
    const s = session.state();
    expect(s).toMatchObject({ phase: 'connect', busy: false, address });
    return s.phase === 'connect' ? s.problem : undefined;
  };
  expect(await tried('http://127.0.0.1:1')).toContain('could not be reached');
  expect(await tried('box:port')).toContain('not an address');
  expect(await tried(await answering(200, '{"hello":1}'))).toContain('not a JellyMind server');
  expect(await tried(await answering(401, '{"problem":"Sign in"}'))).toContain('older version');
  // A JellyMind server whose Jellyfin is away: that is seen when signing in.
  await session.connect(await answering(200, JSON.stringify({ ok: { address: 'http://127.0.0.1:1', id: 'x', name: 'Away' } })));
  expect((await until(session, 'sign-in', (s) => s.quick.state === 'failed')).quick).toMatchObject({ problem: expect.stringContaining('its Jellyfin server could not be reached') });
  session.otherServer();
  // And one that names a Jellyfin which is not its own.
  await session.connect(await answering(200, JSON.stringify({ ok: { address: mock.url, id: 'another', name: 'Other' } })));
  await session.signIn(MOCK_USER.username, MOCK_USER.password);
  expect(session.state()).toMatchObject({ phase: 'sign-in', problem: expect.stringContaining('another Jellyfin server') });
});
it('signs out, and leaves only the address behind', async () => {
  const { session, viewer } = await signedIn();
  const { token } = JSON.parse((await settled(), disk.get('connection')) ?? '{}') as { token: string };
  session.signOut();
  expect(session.state()).toMatchObject({ phase: 'connect', address: server.url });
  // Something that was on its way when the viewer left.
  await viewer.refresh().catch(() => {});
  await settled();
  expect([...disk.keys()].toSorted()).toEqual(['address', 'device-id']);
  expect([...disk.values()].join()).not.toContain(token);
  expect((await app()).state().phase).toBe('connect');
});
it('stays signed in while the server is away, and comes back by itself', async () => {
  await signedIn();
  await settled();
  const kept = JSON.parse(disk.get('connection') ?? '{}') as { server: { jellyfin: { address: string } } };
  disk.set('connection', JSON.stringify({ ...kept, server: { ...kept.server, jellyfin: { ...kept.server.jellyfin, address: 'http://127.0.0.1:1' } } }));
  const session = await app(30);
  expect(session.state()).toMatchObject({ phase: 'away', problem: 'Jellyfin could not be reached' });
  const seen: string[] = [];
  session.subscribe(() => seen.push(session.state().phase));
  await vi.waitFor(() => expect(seen.length).toBeGreaterThan(3));
  expect(new Set(seen)).toEqual(new Set(['away']));
  session.otherServer();
  await settled();
  expect(disk.has('connection')).toBe(false);
});
it('asks to sign in again when the sign-in was taken back', async () => {
  await signedIn();
  await settled();
  disk.set('connection', JSON.stringify({ ...(JSON.parse(disk.get('connection') ?? '{}') as object), token: 'taken-back' }));
  const session = await app();
  expect(session.state()).toMatchObject({ phase: 'sign-in', problem: expect.stringContaining('Sign in again') });
});

it('changes nothing on Jellyfin in read-only, and the server keeps it for the next device', async () => {
  const before = mock.writes.length;
  const { viewer } = await signedIn(true);
  const film = mock.titles.find((t) => t.Name === 'Kite Season')?.Id ?? '';
  await viewer.setFavourite(film, true);
  await viewer.setLater(film, true);
  expect(viewer.card(film)).toMatchObject({ favourite: true, later: true });
  expect(changesSince(before)).toEqual([]);
  disk = new Map();
  const { viewer: other } = await signedIn(true);
  expect(other.card(film)).toMatchObject({ favourite: true, later: true });
  await other.setFavourite(film, false);
  await other.setLater(film, false);
});
it('saves to Jellyfin otherwise', async () => {
  const before = mock.writes.length;
  const { viewer } = await signedIn(false);
  const film = mock.titles.find((t) => t.Name === 'Fern Valley')?.Id ?? '';
  await viewer.setFavourite(film, true);
  expect(changesSince(before)).toEqual(['POST /UserFavoriteItems/{itemId}']);
  await viewer.setFavourite(film, false);
});
it('keeps the suggestion in its place when it is saved from Home', async () => {
  const { viewer } = await signedIn();
  const { hero, heroWhy } = viewer.home();
  await viewer.setFavourite(hero?.id ?? '', true);
  await viewer.refresh();
  expect(viewer.home()).toMatchObject({ hero: { id: hero?.id, favourite: true }, heroWhy });
  await viewer.setFavourite(hero?.id ?? '', false);
});
it('opens the pages of a film and of a show', async () => {
  const { viewer } = await signedIn();
  const idOf = (name: string) => mock.titles.find((t) => t.Name === name)?.Id ?? '';
  const film = await viewer.details(idOf('Second Sun'));
  expect(film.card).toMatchObject({ title: 'Second Sun', type: 'Movie' });
  const alike = await viewer.alike(film.card);
  expect(alike.cards.length).toBeGreaterThan(0);
  expect(alike.cards.map((c) => c.id)).not.toContain(film.card.id);
  expect((await viewer.details(idOf('Hollow Pines'))).episodes?.map((e) => e.title)).toEqual(['Arrival', 'The Quarry', 'Frost Line']);
  const list = viewer.home().rows.flatMap((r) => ('lists' in r ? r.lists : [])).find((l) => l.title === 'Lost at Sea');
  expect((await viewer.listItems(list?.id ?? '')).map((c) => c.title)).toEqual(['Night Ferry', 'Low Tide', 'Cold Pier', 'Glass Harbor']);
});
it('asks for pictures in few widths, without the sign-in in the address', async () => {
  const { viewer } = await signedIn();
  const { hero } = viewer.home();
  const url = new URL(viewer.picture(hero?.poster, 208) ?? '');
  expect(url.origin).toBe(mock.url);
  expect(url.href).toContain('300');
  expect(url.href).not.toMatch(/token|key/i);
  expect((await fetch(url)).status).toBe(200);
  expect(viewer.picture('http://elsewhere/picture.png', 100)).toBeUndefined();
  expect(viewer.picture(undefined, 100)).toBeUndefined();
});

/** A file for a title, long enough for a place to be kept. */
const give = (name: string, clip: keyof typeof CLIPS): string => {
  const id = mock.titles.find((t) => t.Name === name)?.Id ?? '';
  mock.files.set(id, { ...CLIPS[clip], seconds: 400 });
  return id;
};
it('plays a file as it is, and keeps the place away from Jellyfin in read-only', async () => {
  const before = mock.writes.length;
  const id = give('Paper Lanterns', 'MP4, H.264 + AAC');
  const { viewer } = await signedIn(true);
  const film = await viewer.film(id, false);
  expect(film).toMatchObject({ title: 'Paper Lanterns', subtitle: '', duration: 400, startAt: 0, sounds: [{ index: 1 }], subtitles: [{ index: 2 }] });
  const plan = await film.plan(0, { subtitle: null });
  expect(plan).toMatchObject({ kind: 'file', start: 0 });
  // Looked at once before the player gets it.
  expect(mock.requests.at(-1)).toMatchObject({ method: 'GET', path: expect.stringContaining('/stream') });
  // As Vega's player sends it, and as it would arrive with the quotes left in.
  const answer = async (authorization: string) => (plan.kind === 'file' ? (await fetch(plan.url, { headers: { authorization, range: 'bytes=0-1' } })).status : 0);
  const { authorization } = plan as FilePlan;
  expect(await answer(withoutQuotes(authorization))).toBe(200);
  expect(await answer(authorization.replaceAll('"', '\\"'))).toBe(401);
  await film.record(0, 'start', plan);
  await film.record(150, 'stop', plan);
  await film.done(plan);
  expect(changesSince(before)).toEqual(['POST /Items/{itemId}/PlaybackInfo']);
  await vi.waitFor(() => expect(viewer.home().rows.find((r) => r.id === 'finish')).toMatchObject({ cards: expect.arrayContaining([expect.objectContaining({ id, position: 150 })]) }));
  expect((await viewer.film(id, false)).startAt).toBe(150);
  expect((await viewer.film(id, true)).startAt).toBe(0);
});
it('has a file converted, says so to Jellyfin otherwise, and ends the conversion', async () => {
  const id = give('Spare Keys', 'MKV, MPEG-2 + AC-3');
  const { viewer } = await signedIn(false);
  const before = mock.writes.length;
  const film = await viewer.film(id, false);
  const plan = await film.plan(100, { subtitle: null });
  expect(plan).toMatchObject({ kind: 'stream', work: 'converted', start: 100 });
  // The first piece is what starts it.
  if (plan.kind === 'stream') await fetch(`${mock.url}/Videos/${id}/hls1/main/0.ts?${new URL(plan.url).searchParams}&runtimeTicks=0&actualSegmentLengthTicks=1`);
  expect(mock.conversions).toHaveLength(1);
  await film.record(100, 'start', plan);
  expect(mock.writes.at(-1)?.body).toMatchObject({ PlayMethod: 'Transcode', PlaySessionId: plan.playSessionId, PositionTicks: 1e9 });
  const other = await film.plan(120, { sound: 1, subtitle: 2 }, plan);
  expect(mock.conversions).toHaveLength(0);
  expect(mock.writes.at(-1)?.body).toMatchObject({ AudioStreamIndex: 1, SubtitleStreamIndex: 2, StartTimeTicks: 1.2e9 });
  await film.record(120, 'stop', other);
  await film.done(other);
  expect(changesSince(before)).toEqual([
    'POST /Items/{itemId}/PlaybackInfo', 'POST /Sessions/Playing', 'DELETE /Videos/ActiveEncodings', 'POST /Items/{itemId}/PlaybackInfo', 'POST /Sessions/Playing/Stopped', 'DELETE /Videos/ActiveEncodings',
  ]);
  expect(viewer.card(id)?.position).toBe(120);
});
it('says in words that an account may not have a film converted', async () => {
  const id = give('Spare Keys', 'MKV, MPEG-2 + AC-3');
  const { viewer } = await signedIn(true);
  mock.rights.set(USER_ID, { video: false, sound: false, repackage: true });
  const film = await viewer.film(id, false);
  const said = await film.plan(0, { subtitle: null }).catch(explain);
  mock.rights.delete(USER_ID);
  expect(said).toContain('your Jellyfin account may not do that');
});
it('plays the next episode of a show, and suggests what follows', async () => {
  const { viewer } = await signedIn(true);
  const idOf = (name: string) => mock.titles.find((t) => t.Name === name)?.Id ?? '';
  const film = await viewer.film(idOf('Hollow Pines'), false);
  expect(film).toMatchObject({ title: 'Hollow Pines', subtitle: 'S1 E1 · Arrival', next: { title: 'The Quarry' } });
  const last = await viewer.film(idOf('Frost Line'), false);
  expect(last.next).toBeUndefined();
  expect((await (await viewer.film(idOf('Low Tide'), false)).after())?.type).toBe('Movie');
});

it('plays a channel made from a title, and the channel moves on once that is over', async () => {
  const { viewer } = await signedIn(true);
  const before = mock.writes.length;
  const seed = viewer.titles().find((c) => c.title === 'Low Tide') as Card;
  const id = await viewer.startChannel(seed);
  // Pressed twice it is still one channel.
  expect(await viewer.startChannel(seed)).toBe(id);
  const own = (await viewer.channels()).filter((c) => !c.automatic);
  expect(own).toMatchObject([{ channel: { id, title: 'Low Tide', items: [seed.id], alike: true } }]);
  expect(own[0]?.count).toBeGreaterThan(1);
  expect((await viewer.findChannels('low tide')).fits[0]?.id).toBe(id);

  const lineup = async () => (await viewer.channel(id, 4))?.lineup ?? [];
  const [now, next, third] = await lineup();
  give(viewer.card(now?.id ?? '')?.title ?? '', 'MP4, H.264 + AAC');
  const film = await viewer.film(now?.id ?? '', false, { id, round: now?.round ?? 0, title: 'Low Tide' });
  const plan = await film.plan(0, { subtitle: null });
  expect(film.channel?.title).toBe('Low Tide');
  void film.record(0, 'start', plan);
  const [follows] = (await film.channel?.follows()) ?? [];
  expect(follows).toMatchObject({ card: { id: next?.id }, on: { id, round: next?.round } });
  // Left in the middle, it waits there.
  await film.record(10, 'stop', plan);
  expect((await lineup())[0]?.id).toBe(now?.id);
  expect((await viewer.channels()).find((c) => c.channel.id === id)?.current).toBe(true);
  const again = await viewer.film(now?.id ?? '', false, { id, round: now?.round ?? 0, title: 'Low Tide' });
  await again.record(0, 'start', plan);
  await again.record(again.duration, 'stop', plan);
  expect((await lineup()).slice(0, 2)).toMatchObject([{ id: next?.id }, { id: third?.id }]);
  expect(changesSince(before)).toEqual(['POST /Items/{itemId}/PlaybackInfo']);
});
it('makes one channel from a search, renames it and deletes it', async () => {
  const { viewer } = await signedIn(true);
  const before = mock.writes.length;
  const { titles } = await viewer.seeker.ask('stormy sea', new AbortController().signal);
  const found = titles.map((t) => t.card);
  const id = await viewer.channelFrom('stormy sea', found);
  const kept = async () => (await viewer.channels()).find((c) => c.channel.id === id);
  const first = await kept();
  expect(first).toMatchObject({ channel: { title: 'Stormy sea', alike: true } });
  const items = first?.channel.items ?? [];
  expect(items.length).toBeGreaterThan(0);
  expect(found.map((c) => c.id)).toEqual(expect.arrayContaining(items));
  expect(viewer.own(id)).toEqual({ title: 'Stormy sea', shared: false, words: '' });
  // Pressed twice it is still one channel, also under another name.
  await viewer.renameChannel(id, '  By the sea ');
  expect(await viewer.channelFrom('stormy sea', found)).toBe(id);
  expect((await kept())?.channel).toEqual({ ...first?.channel, title: 'By the sea' });

  // Nothing that is left out can start one. What no word fits, such as an actor's film, can.
  await expect(viewer.channelFrom('stormy sea', found.map((c) => ({ ...c, hidden: true })))).rejects.toThrow('nothing here');
  const other = await viewer.channelFrom('qqqq', viewer.titles().filter((c) => c.type === 'Movie').slice(0, 6));
  expect((await viewer.channels()).find((c) => c.channel.id === other)?.channel.items?.length).toBeLessThanOrEqual(4);
  await viewer.removeChannel(other);

  await viewer.removeChannel(id);
  expect(viewer.kept(id)).toBe(false);
  expect(await kept()).toBeUndefined();
  await expect(viewer.renameChannel(id, 'Gone')).rejects.toThrow('not there any more');
  // Those made for the viewer are not theirs to change.
  for (const c of await viewer.channels()) if (c.automatic) expect(viewer.own(c.channel.id)).toBeUndefined();
  expect(changesSince(before)).toEqual([]);
});
it('finds titles by what they are about, and by themselves when the server is away', async () => {
  const { viewer } = await signedIn(true);
  const { signal } = new AbortController();
  expect(await viewer.seeker.able()).toMatchObject({ items: expect.any(Number), llm: false });
  const found = await viewer.seeker.ask('low tide', signal);
  expect(found.titles[0]?.card.title).toBe('Low Tide');
  const given = new AbortController();
  const late = viewer.seeker.ask('low tide', given.signal);
  given.abort();
  await expect(late).rejects.toThrow();
  const asked = mock.requests.length;
  expect(viewer.seeker.here('low tide').map((m) => m.card.title)).toContain('Low Tide');
  const details = await viewer.details(viewer.titles().find((c) => c.title === 'Low Tide')?.id ?? '');
  const person = details.people[0]?.name ?? '';
  expect(viewer.seeker.here(person)).toEqual([{ card: expect.objectContaining({ title: 'Low Tide' }), why: `With ${person}` }]);
  expect(mock.requests.slice(asked).map((r) => r.method)).toEqual(['GET']);
});
it('keeps My list as it is changed', async () => {
  const { viewer } = await signedIn(true);
  const [a, b] = viewer.titles().filter((c) => !c.favourite && c.type === 'Movie');
  const row = (id: string) => viewer.mine().find((r) => r.id === id) as { cards?: Card[] } | undefined;
  await viewer.setFavourite(a?.id ?? '', true);
  await viewer.setLater(b?.id ?? '', true);
  await viewer.setLater(a?.id ?? '', true);
  await vi.waitFor(() => {
    expect(row('mine')?.cards?.map((c) => c.id)).toContain(a?.id);
    expect(row('queue')?.cards?.map((c) => c.id).slice(-2)).toEqual([b?.id, a?.id]);
  });
  await viewer.setFavourite(a?.id ?? '', false);
  await viewer.setLater(b?.id ?? '', false);
  await viewer.setLater(a?.id ?? '', false);
  await vi.waitFor(() => {
    expect(row('mine')?.cards?.map((c) => c.id) ?? []).not.toContain(a?.id);
    expect(row('queue')?.cards?.map((c) => c.id) ?? []).not.toContain(b?.id);
  });
});
it('rates, hides and marks as watched as the desktop does, and tells Jellyfin nothing in read-only', async () => {
  const { viewer } = await signedIn(true);
  const before = mock.writes.length;
  const film = viewer.titles().find((c) => c.type === 'Movie' && !c.played && !c.position && !c.favourite && c.title !== viewer.home().hero?.title) as Card;
  const { id } = film;
  await viewer.setRating(id, 5);
  await vi.waitFor(() => expect(viewer.card(id)?.mine).toBe(5));
  await viewer.setRating(id, undefined);
  expect(viewer.card(id)?.mine).toBeUndefined();

  // Not suggested, but still on My list and still found by its name.
  await viewer.setFavourite(id, true);
  await viewer.setHidden(id, true);
  const cards = (rows: readonly object[]) => rows.flatMap((r) => ('cards' in r ? (r.cards as Card[]) : [])).map((c) => c.id);
  await vi.waitFor(() => {
    expect(viewer.row('hidden')?.cards.map((c) => c.id)).toEqual([id]);
    expect(cards(viewer.home().rows.filter((r) => /^(?:genre|top|fresh)/.test(r.id)))).not.toContain(id);
    expect(cards(viewer.mine())).toContain(id);
  });
  expect(viewer.seeker.here(film.title).map((m) => m.card.id)).toContain(id);
  await viewer.setHidden(id, false);
  await viewer.setFavourite(id, false);
  await vi.waitFor(() => expect(viewer.row('hidden')?.cards).toEqual([]));

  // The suggestion of the day makes room when nobody wants it.
  const hero = viewer.home().hero?.id ?? '';
  await viewer.setHidden(hero, true);
  await vi.waitFor(() => expect(viewer.home().hero?.id).not.toBe(hero));
  await viewer.setHidden(hero, false);
  expect(changesSince(before)).toEqual([]);
});
it('takes what is watched out of the queue, and puts it back in its place when that was a mistake', async () => {
  const { viewer } = await signedIn(true);
  const before = mock.writes.length;
  const [a, b, c] = viewer.titles().filter((t) => t.type === 'Movie' && !t.played).map((t) => t.id) as [string, string, string];
  const queue = () => (viewer.mine().find((r) => r.id === 'queue') as { cards?: Card[] } | undefined)?.cards?.map((t) => t.id) ?? [];
  for (const id of [a, b, c]) await viewer.setLater(id, true);
  await vi.waitFor(() => expect(queue().slice(-3)).toEqual([a, b, c]));
  const spot = await viewer.setPlayed(b, true);
  await vi.waitFor(() => expect(queue().slice(-2)).toEqual([a, c]));
  expect(viewer.card(b)?.played).toBe(true);
  expect(viewer.history().map((t) => t.id)).toContain(b);
  await viewer.setPlayed(b, false, spot);
  await vi.waitFor(() => expect(queue().slice(-3)).toEqual([a, b, c]));
  for (const id of [a, b, c]) await viewer.setLater(id, false);

  await viewer.setPlayed(a, true);
  await viewer.setPlayed(b, true);
  await vi.waitFor(() => expect(viewer.history().map((t) => t.id)).toEqual(expect.arrayContaining([a, b])));
  // One by itself is gone by the time it is said, and the rest stays.
  const rest = viewer.history().map((t) => t.id).filter((id) => id !== b);
  await viewer.forget(b);
  expect(viewer.history().map((t) => t.id)).toEqual(rest);
  const of = viewer.history().length;
  expect(await viewer.clearHistory()).toEqual({ cleared: of, of });
  await vi.waitFor(() => expect(viewer.history()).toEqual([]));
  expect(changesSince(before)).toEqual([]);
});
it('takes one title out of the history on Jellyfin where that may be changed, and says so when it is refused', async () => {
  const { viewer } = await signedIn(false);
  const id = viewer.titles().find((c) => c.type === 'Movie' && !c.played && !c.position)?.id ?? '';
  await viewer.setPlayed(id, true);
  await vi.waitFor(() => expect(viewer.history().map((t) => t.id)).toContain(id));
  const before = mock.writes.length;
  await viewer.forget(id);
  expect(viewer.history().map((t) => t.id)).not.toContain(id);
  expect(changesSince(before)).toEqual(['DELETE /UserPlayedItems/{itemId}']);
  await expect(viewer.forget('0'.repeat(32))).rejects.toThrow();
});
it('marks as watched on Jellyfin where that may be changed', async () => {
  const { viewer } = await signedIn(false);
  const before = mock.writes.length;
  const id = viewer.titles().find((c) => c.type === 'Movie' && !c.played && !c.position)?.id ?? '';
  await viewer.setPlayed(id, true);
  await viewer.setPlayed(id, false);
  // Ratings and what is not of interest are JellyMind's own.
  await viewer.setRating(id, 2);
  await viewer.setHidden(id, true);
  await viewer.setRating(id, undefined);
  await viewer.setHidden(id, false);
  expect(changesSince(before)).toEqual(['POST /UserPlayedItems/{itemId}', 'DELETE /UserPlayedItems/{itemId}']);
});
it('makes a channel from rules, changes it, and says what it leaves out', async () => {
  const { viewer } = await signedIn(true);
  const before = mock.writes.length;
  const draft = { title: '', seed: 5, rules: { type: 'Movie', genres: ['Comedy', 'Thriller'], anyGenre: true }, notGenres: ['Crime'] } as const satisfies ChannelDraft;
  const there = (await viewer.preview(draft)).map((c) => c.title);
  expect(there).toEqual(expect.arrayContaining(['Night Ferry', 'Spare Keys']));
  expect(there).not.toContain('Late Shift');
  const id = await viewer.saveChannel(draft, false);
  const card = (await viewer.channels()).find((c) => c.channel.id === id);
  expect(card).toMatchObject({ count: there.length, channel: { title: 'Movies · Comedy or Thriller', notGenres: ['Crime'] } });
  expect(viewer.own(id)).toEqual({ title: 'Movies · Comedy or Thriller', shared: false, words: 'Movies · Comedy or Thriller · Not Crime' });

  const now = viewer.draft(id) as ChannelDraft;
  expect(await viewer.saveChannel({ ...now, title: 'Laughs', notGenres: [] }, true)).toBe(id);
  expect(viewer.own(id)).toEqual({ title: 'Laughs', shared: true, words: 'Movies · Comedy or Thriller' });
  expect((await viewer.channel(id, 4))?.titles.map((t) => t.title)).toContain('Late Shift');
  await viewer.removeChannel(id);
  // Deleted elsewhere while it was being changed.
  await expect(viewer.saveChannel(now, false)).rejects.toThrow('not there any more');
  expect(viewer.draft(id)).toBeUndefined();
  expect(changesSince(before)).toEqual([]);
});
it('narrows what a list shows, by more words', async () => {
  const { viewer } = await signedIn(true);
  const list = viewer.titles().filter((c) => c.genres.includes('Drama') || c.genres.includes('Comedy'));
  const among = viewer.seekerIn(() => list);
  const { signal } = new AbortController();
  const films = await among.ask('movies, no romance', signal);
  const titles = films.titles.map((m) => m.card);
  expect(titles.length).toBeGreaterThan(0);
  for (const c of titles) expect([c.type, c.genres.includes('Romance'), list.some((l) => l.id === c.id)]).toEqual(['Movie', false, true]);
  const short = (await among.ask('under 100 minutes', signal, { before: films.plan })).titles.map((m) => m.card);
  expect(short.length).toBeLessThan(titles.length);
  expect(titles.map((c) => c.id)).toEqual(expect.arrayContaining(short.map((c) => c.id)));
  expect(among.here('spare').map((m) => m.card.title)).toEqual(['Spare Keys']);
  expect(among.here('night ferry')).toEqual([]);
});
