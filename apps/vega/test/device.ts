/**
 * Builds the app and uses it on Amazon's virtual device with the keys of a remote, against a mock Jellyfin and a real
 * JellyMind server on this machine. A picture of each screen goes to out/vega/, to be looked at: whether a screen looks
 * right is not something this script can tell. What it can, it checks on the other side, by what reaches the mock.
 *   node apps/vega/test/device.ts [--titles 2000] [--no-build]
 *   node apps/vega/test/device.ts --stay     starts everything and leaves it to you, until Ctrl+C
 * Needs macOS with the Vega SDK, and "pnpm install" in apps/vega.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MOCK_USER } from '@jellymind/jellyfin-mock';
import { openStand, type Stand } from './stand.ts';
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
let screens = 0;
const show = async (name: string) => {
  const file = `${String(++screens).padStart(2, '0')}-${name}.png`;
  writeFileSync(join(pictures, file), await (device as VirtualDevice).still());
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
  await press('SELECT', small ? idOf('Second Sun') : 'GET /Items');
  await wait(500);
  await show('film');
  await press('DOWN RIGHT RIGHT');
  await show('film-more-like-this');
  await press('BACK');
  await show('back-on-home');
  await press('DOWN');
  await press('SELECT', small ? idOf('Signal North') : 'GET /Items');
  await wait(500);
  await show('show');
  await press('DOWN DOWN RIGHT');
  await show('show-episodes');
  await press('SELECT');
  await wait(600);
  await show('playing-comes-later');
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
  assert.deepEqual(changes(), [], 'read-only changed something on Jellyfin');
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
  await press('DOWN SELECT', 'GET /Items');
  await wait(3000);
  await press('RIGHT SELECT');
  await until('it is a favourite on Jellyfin', () => changes().length > 0);
  assert.deepEqual(changes(), ['POST /UserFavoriteItems/{itemId}']);
  await show('on-my-list');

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
    }
    say(`passed. Look at the pictures in ${pictures}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.stack : e);
  process.exitCode = 1;
} finally {
  await stop();
}
