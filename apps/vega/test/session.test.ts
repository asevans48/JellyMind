/** From the address to a library on the screen, against a mock Jellyfin and a real JellyMind server in this process. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeEmbedder } from '@jellymind/ai';
import { loadConfig } from '@jellymind/contracts';
import { MOCK_API_KEY, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { PostgresStore } from '@jellymind/store-postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { pglite } from '../../../packages/store-postgres/test/pglite.ts';
import { run, type Running } from '../../server/src/run.ts';
import { Keep } from '../src/logic/keep.ts';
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
