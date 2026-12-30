/**
 * Builds the app and uses it on Amazon's virtual device with the keys of a remote, against a mock Jellyfin and a real
 * JellyMind server on this machine. A picture of each screen goes to out/vega/, to be looked at: whether a screen looks
 * right is not something this script can tell. What it can, it checks on the other side, by what reaches the mock.
 *   node apps/vega/test/device.ts [--titles 2000] [--no-build]
 *   node apps/vega/test/device.ts --stay     starts everything and leaves it to you, until Ctrl+C
 * Needs macOS with the Vega SDK, ffmpeg with libx264 for the videos it plays, and "pnpm install" in apps/vega.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MOCK_USER, USER_ID, type MockJellyfin } from '@jellymind/jellyfin-mock';
import { openStand, SECONDS, type Stand } from './stand.ts';
import { vega, VirtualDevice, wait } from './virtual.ts';

const { values: o } = parseArgs({ options: { titles: { type: 'string' }, stay: { type: 'boolean' }, 'no-build': { type: 'boolean' } } });
const app = join(import.meta.dirname, '..');
const pictures = join(app, '../../out/vega');
const APP = 'com.jellymind.tv.main';
const PACKAGE = join(app, 'build/aarch64-release/vega_aarch64.vpkg');
/** From the first letter of the keyboard to its last button. */
const DONE = 'DOWN DOWN DOWN DOWN RIGHT SELECT';

const from = performance.now();
const say = (line: string) => console.log(`${((performance.now() - from) / 1000).toFixed(1).padStart(6)} s  ${line}`);
let stand: Stand | undefined;
let device: VirtualDevice | undefined;
const until = async (what: string, f: () => boolean, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(100)) if (f()) return;
  throw new Error(`Waited in vain until ${what}`);
};
/** The log of the device from the start of the app. */
let log = '';
let screens = 0;
/** With `moving`, the screen as it is at this moment: a video never stands still, and the controls over it go away. */
const show = async (name: string, moving = false) => {
  const file = `${String(++screens).padStart(2, '0')}-${name}.png`;
  writeFileSync(join(pictures, file), await (moving ? (device as VirtualDevice).picture() : (device as VirtualDevice).still()));
  say(file);
};

async function walk({ mock, port }: Stand, tv: VirtualDevice): Promise<void> {
  const asked = (route: string, since: number) => mock.requests.slice(since).some((r) => `${r.method} ${r.path} ${JSON.stringify(r.query)}`.includes(route));
  const given = mock.writes.length;
  /** What the app sent that can change something, apart from signing in. */
  const changes = () => mock.writes.slice(given).map((w) => w.route).filter((r) => !/^POST \/(?:Users\/Authenticate|QuickConnect\/)/.test(r));
  const idOf = (name: string) => mock.titles.find((t) => t.Name === name)?.Id ?? '';
  /** Presses keys, and waits until that made the app ask Jellyfin for something. */
  const press = async (keys: string, route?: string) => {
    const before = mock.requests.length;
    await tv.press(keys);
    if (route) await until(`the app asked for ${route}`, () => asked(route, before));
  };

  await wait(2000);
  await show('connect');
  await press('SELECT');
  await wait(1000);
  await tv.type(`10.0.2.2:${port}`);
  await show('keyboard');
  await tv.press(DONE);
  await until('a code is shown', () => mock.codes().length > 0);
  await show('sign-in');
  const signedIn = mock.requests.length;
  for (const code of mock.codes()) mock.approveQuickConnect(code);
  await until('pictures are asked for', () => asked('/Images/', signedIn));
  await wait(1500);
  await show('home');
  await press('DOWN');
  await show('home-first-row');
  // With the usual library, Second Sun was left half way, and so was the first episode of Signal North.
  const small = o.titles === undefined;
  await press('MENU', small ? idOf('Second Sun') : 'GET /Items');
  await wait(500);
  await show('film');
  await press('DOWN RIGHT RIGHT');
  await show('film-more-like-this');
  await press('BACK');
  await show('back-on-home');
  await press('DOWN');
  await press('MENU', small ? idOf('Signal North') : 'GET /Items');
  await wait(500);
  await show('show');
  await press('DOWN DOWN RIGHT');
  await show('show-episodes');

  // A file as it is, with nothing told to Jellyfin.
  await press('SELECT', '/stream');
  await wait(3500);
  await show('episode-plays', true);
  // The app looks at a file once before the player gets it.
  assert(mock.requests.filter((r) => r.path.endsWith('/stream')).length >= 2, 'the player did not ask for the file');
  // The offer is where Select goes first.
  await press('SELECT');
  await press('FASTFORWARD FASTFORWARD RIGHT');
  await wait(2500);
  await press('PLAYPAUSE');
  await wait(600);
  await show('episode-paused', true);
  await wait(5000);
  const asked1 = mock.requests.length;
  await press('BACK');
  await wait(2500);
  await show('show-after-playing');
  assert(!asked('/stream', asked1), 'the player asked for more after it was closed');
  assert.deepEqual([...new Set(changes())], ['POST /Items/{itemId}/PlaybackInfo'], 'read-only told Jellyfin more than the question how to play');
  await press('BACK');
  await press('DOWN RIGHT RIGHT RIGHT RIGHT');
  await show('home-along-a-row');
  // Four rows further down, as it happens to be with the usual library.
  await press('DOWN DOWN DOWN DOWN SELECT');
  await wait(500);
  await show('collection');
  await press('BACK');
  await press('BACK');
  await press('LEFT');
  await show('menu');
  await press('DOWN SELECT');
  await show('account');
  await press('SELECT RIGHT');
  await show('sign-out');
  await press('SELECT');
  await show('signed-out');

  // Once more with a password, with read-only off, and on a server without Quick Connect.
  mock.quickConnect = false;
  await press('DOWN SELECT', 'POST /QuickConnect/Initiate');
  await wait(800);
  await press('SELECT');
  await show('no-quick-connect');
  await press('UP UP RIGHT UP SELECT');
  await wait(1000);
  await tv.type(MOCK_USER.username);
  await tv.press(DONE);
  await press('DOWN SELECT');
  await wait(1000);
  await tv.type('wrong');
  await press(DONE, 'POST /Users/AuthenticateByName');
  await wait(800);
  await show('wrong-password');
  await press('SELECT');
  await wait(1000);
  // "Clear" first: down to its row, all the way to the right.
  await press('DOWN DOWN DOWN RIGHT RIGHT RIGHT RIGHT RIGHT SELECT');
  await tv.type(MOCK_USER.password);
  const second = mock.writes.length;
  await press('DOWN SELECT', 'GET /Items');
  await wait(3000);
  await press('RIGHT RIGHT SELECT');
  await until('it is a favourite on Jellyfin', () => mock.writes.slice(second).some((w) => w.route === 'POST /UserFavoriteItems/{itemId}'));
  await show('on-my-list');
  if (small) await play(mock, tv, press, idOf);

  const before = mock.requests.length;
  await tv.again(APP);
  await until('the library is read', () => asked('GET /Items', before));
  assert(!asked('POST /Users/', before), 'started again, the app is still signed in');
  await wait(1500);
  await show('started-again');
  await press('LEFT DOWN SELECT');
  await wait(500);
  await press('SELECT RIGHT SELECT');
  await wait(500);
  const out = mock.requests.length;
  await tv.again(APP);
  await wait(3000);
  await show('signed-out-again');
  assert.equal(mock.requests.length, out, 'signed out, the app has nothing to ask Jellyfin with');
}

/** Everything about playing that Jellyfin can see, with read-only off. Starts on Home, with Cold Pier as the suggestion. */
async function play(mock: MockJellyfin, tv: VirtualDevice, press: (keys: string, route?: string) => Promise<void>, idOf: (name: string) => string): Promise<void> {
  type Told = { ItemId?: string; PositionTicks?: number; AudioStreamIndex?: number; SubtitleStreamIndex?: number };
  const told = (what: string, name: string, since = 0) => mock.requests.slice(since).filter((r) => r.method === 'POST' && r.route.endsWith(what)).map((r) => r.body as Told).filter((b) => b.ItemId === idOf(name)).map((b) => (b.PositionTicks ?? 0) / 1e7);
  const last = (list: number[]) => list.at(-1) ?? Number.NaN;
  const near = (at: number, wanted: number, by: number, what: string) => assert(Math.abs(at - wanted) <= by, `${what}: at ${at.toFixed(1)} s, and not about ${wanted.toFixed(1)}`);
  const SEGMENT = '/hls1/';
  /** Nothing is converted any more, and no piece was asked for after the last stop. */
  const quiet = async (since: number) => {
    await until('the conversion was stopped', () => mock.conversions.length === 0 && mock.requests.slice(since).some((r) => r.route === 'DELETE /Videos/ActiveEncodings'));
    await wait(2500);
    const routes = mock.requests.slice(since).map((r) => r.route);
    const stopped = routes.lastIndexOf('DELETE /Videos/ActiveEncodings');
    assert(!routes.slice(stopped).some((r) => r.includes(SEGMENT)), 'a piece was asked for after the stop');
    assert.equal(mock.conversions.length, 0, 'a conversion is running again');
  };

  // The DVD rip has to be converted. It was left at 160 seconds of 400.
  let since = mock.requests.length;
  await press('DOWN MENU', idOf('Second Sun'));
  await wait(800);
  await press('SELECT', SEGMENT);
  await until('the start is told', () => told('/Playing', 'Second Sun', since).length > 0);
  near(last(told('/Playing', 'Second Sun', since)), 160, 3, 'it did not start where it was left');
  assert.equal(mock.conversions.length, 1);
  await press('UP');
  await show('film-converted', true);
  await until('it is told how far it is', () => told('/Progress', 'Second Sun', since).length > 0);
  near(last(told('/Progress', 'Second Sun', since)), 170, 4, 'the film does not move');
  await press('FASTFORWARD');
  await wait(2500);
  await press('REWIND LEFT');
  await wait(2500);
  await press('SELECT');
  await wait(600);
  await show('film-paused');
  await press('DOWN SELECT');
  await wait(300);
  await show('film-tracks');
  const [first] = mock.conversions;
  await press('DOWN SELECT', 'PlaybackInfo');
  await until('it is converted with the other sound', () => mock.conversions.length === 1 && mock.conversions[0]?.playSessionId !== first?.playSessionId);
  const question = () => mock.requests.filter((r) => r.route === 'POST /Items/{itemId}/PlaybackInfo').at(-1)?.body as Told;
  assert.equal(question().AudioStreamIndex, 2);
  assert.equal(question().SubtitleStreamIndex, -1);
  await wait(3000);
  await press('DOWN DOWN SELECT RIGHT DOWN SELECT', 'PlaybackInfo');
  assert.equal(question().SubtitleStreamIndex, 3);
  assert.equal(question().AudioStreamIndex, 2);
  await wait(5000);
  await press('UP');
  await show('film-with-subtitles', true);
  await press('BACK');
  await until('the stop is told', () => told('/Stopped', 'Second Sun', since).length > 0);
  await quiet(since);
  const left = last(told('/Stopped', 'Second Sun', since));
  await show('film-offers-resume');
  since = mock.requests.length;
  await press('SELECT', SEGMENT);
  await until('the start is told', () => told('/Playing', 'Second Sun', since).length > 0);
  near(last(told('/Playing', 'Second Sun', since)), left, 3, 'it did not resume where it was stopped');
  await press('BACK');
  await quiet(since);

  // An account that may not convert.
  mock.rights.set(USER_ID, { video: false, sound: false, repackage: true });
  await press('SELECT', 'PlaybackInfo');
  await wait(1000);
  await show('may-not-convert');
  mock.rights.delete(USER_ID);
  since = mock.requests.length;
  await press('SELECT');
  await wait(1500);
  await show('film-after-refusal');
  assert(!mock.requests.slice(since).some((r) => r.route.endsWith('/PlaybackInfo')), 'the key that left the player pressed Resume behind it');
  await press('BACK');

  // To the end of an episode, and on to the next.
  since = mock.requests.length;
  await press('DOWN SELECT', '/stream');
  await until('the start is told', () => told('/Playing', 'Icebound', since).length > 0);
  const began = last(told('/Playing', 'Icebound', since));
  near(began, 220, 3, 'the episode did not resume');
  await press('FASTFORWARD FASTFORWARD FASTFORWARD FASTFORWARD FASTFORWARD');
  await wait(3000);
  await show('next-is-offered', true);
  await press('FASTFORWARD');
  await until('it is over', () => told('/Stopped', 'Icebound', since).length > 0);
  assert.equal(last(told('/Stopped', 'Icebound', since)), SECONDS);
  await wait(1000);
  await show('countdown', true);
  await until('the next one starts', () => told('/Playing', 'Static', since).length > 0, 25);
  await wait(1000);
  await show('next-episode', true);
  await press('BACK');
  await until('the stop is told', () => told('/Stopped', 'Static', since).length > 0);
  await wait(1500);
  await show('home-after-playing');

  // One that stays black without an error. Nothing is told of it, so its place stays as it was.
  await press('BACK');
  await wait(800);
  since = mock.requests.length;
  await press('SELECT', `${idOf('Cold Pier')}/stream`);
  await wait(2000);
  await show('opening', true);
  await wait(32_000);
  await show('never-starts');
  assert.deepEqual([told('/Playing', 'Cold Pier', since), told('/Stopped', 'Cold Pier', since)], [[], []]);
  await press('RIGHT SELECT');
  await wait(800);

  // Off to the television's own Home, in the middle of a film.
  since = mock.requests.length;
  await press('DOWN SELECT', SEGMENT);
  await until('the start is told', () => told('/Playing', 'Second Sun', since).length > 0);
  await press('HOMEPAGE');
  await quiet(since);
  assert.equal(told('/Stopped', 'Second Sun', since).length, 1);
  since = mock.requests.length;
  await tv.return(APP);
  await until('what others watched is read again', () => mock.requests.slice(since).some((r) => r.path === '/UserItems/Resume'));
  await wait(1500);
  assert(!mock.requests.slice(since).some((r) => r.path === '/System/Info/Public'), 'the app started afresh');
  await show('back-from-elsewhere');

  // The token was in the address of each stream. Vega's log must not have it.
  const token = mock.requests.find((r) => r.query['ApiKey'])?.query['ApiKey'] ?? '';
  assert(/^[0-9a-f]{32}$/.test(token));
  const lines = log.split('\n');
  const withIt = lines.filter((l) => l.includes(token)).length;
  say(`the device's log has ${lines.length} lines, and the token in ${withIt} of them`);
  assert(lines.some((l) => l.includes('com.jellymind.tv')), 'the log could not be read');
  assert.equal(withIt, 0, 'the log of the device holds the token');
}

const stop = async () => {
  const [d, s] = [device, stand];
  device = stand = undefined;
  await Promise.all([d?.stop(), s?.stop()]);
};
try {
  if (!existsSync(join(app, 'node_modules'))) throw new Error('Its packages are not installed: npx -y pnpm@12.31.0 install --dir apps/vega');
  if (!o['no-build']) {
    await vega(['node', join(app, 'node_modules/@react-native-community/cli/build/bin.js'), 'build-vega', '--build-type', 'Release'], { cwd: app, minutes: 10 });
    for (const [kind, name] of [['aarch64', 'vega_aarch64'], ['armv7', 'vega_armv7']] as const) assert(existsSync(join(app, `build/${kind}-release/${name}.vpkg`)), `no package for ${kind}`);
    say('built, for the virtual device and for a stick');
  }
  stand = await openStand({ titles: o.titles ? Number(o.titles) : undefined });
  say(`JellyMind server at port ${stand.port}, with a mock Jellyfin behind it`);
  device = await VirtualDevice.start();
  say('the virtual device is up');
  device.log((text) => (log += text));
  await device.run(PACKAGE, APP);
  say('the app is installed and started');
  if (o.stay) {
    console.log(`In the app, type 10.0.2.2:${stand.port}. Codes are approved by themselves; or sign in as ${MOCK_USER.username} with the password ${MOCK_USER.password}. Ctrl+C ends it.`);
    const ended = new Promise<void>((done) => ['SIGINT', 'SIGTERM'].forEach((s) => process.once(s, () => done())));
    const approve = setInterval(() => stand?.mock.codes().forEach((c) => stand?.mock.approveQuickConnect(c)), 4000);
    await ended;
    clearInterval(approve);
  } else {
    for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => void stop().finally(() => process.exit(1)));
    rmSync(pictures, { recursive: true, force: true });
    mkdirSync(pictures, { recursive: true });
    try {
      await walk(stand, device);
    } catch (e) {
      await show('where-it-failed').catch(() => {});
      throw e;
    } finally {
      writeFileSync(join(pictures, 'device.log'), log);
    }
    say(`passed. Look at the pictures in ${pictures}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.stack : e);
  process.exitCode = 1;
} finally {
  await stop();
}
