/**
 * Builds the app and uses it on Amazon's virtual device with the keys of a remote, against a mock Jellyfin and a real
 * JellyMind server on this machine. A picture of each screen goes to out/vega/, to be looked at: whether a screen looks
 * right is not something this script can tell. What it can, it checks on the other side, by what reaches the mock.
 *   node apps/vega/test/device.ts [--titles 2000] [--no-build]
 *   node apps/vega/test/device.ts --only pages    signs in, and then only search, channels and My list
 *   node apps/vega/test/device.ts --only own      the same for ratings, what is not of interest, and what was watched
 *   node apps/vega/test/device.ts --only spoken   the same for what a screen reader is given
 *   node apps/vega/test/device.ts --only rules    the same for a channel from rules, and for narrowing what was found
 *   node apps/vega/test/device.ts --only row      the same for everything in a row, and for narrowing that
 *   node apps/vega/test/device.ts --only redirects   the same for a Jellyfin server that sends the app elsewhere
 *   node apps/vega/test/device.ts --stay     starts everything and leaves it to you, until Ctrl+C
 * Needs macOS with the Vega SDK, ffmpeg with libx264 for the videos it plays, and "pnpm install" in apps/vega.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MOCK_USER, USER_ID, type MockJellyfin } from '@jellymind/jellyfin-mock';
import { ringIn } from './ring.ts';
import { openStand, SECONDS, type Stand } from './stand.ts';
import { vega, VirtualDevice, wait } from './virtual.ts';

const { values: o } = parseArgs({ options: { titles: { type: 'string' }, stay: { type: 'boolean' }, only: { type: 'string' }, 'no-build': { type: 'boolean' } } });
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
/** The pages of Vega itself and the player's bar have no ring. */
const WITHOUT_RING: readonly string[] = ['keyboard', 'film-paused', 'where-it-failed'];
/** How long a busy machine may take until something has the focus. */
const FOCUS_MS = 15_000;
/** Where the ring is, once something has the focus. Keys pressed before that go elsewhere. */
const stood = async (after = '') => {
  const since = Date.now();
  for (;;) {
    const ring = ringIn(await (device as VirtualDevice).picture());
    if (ring) {
      if (Date.now() - since > 2000) say(`the focus took ${((Date.now() - since) / 1000).toFixed(1)} s${after}`);
      return ring;
    }
    if (Date.now() - since > FOCUS_MS) throw new Error(`Nothing has the focus${after}`);
    await wait(150);
  }
};
/**
 * With `moving`, the screen as it is at this moment: a video never stands still, and the controls over it go away.
 * Otherwise it waits until something has the focus too, so that the next keys have somewhere to go.
 */
const show = async (name: string, moving = false) => {
  const file = `${String(++screens).padStart(2, '0')}-${name}.png`;
  const tv = device as VirtualDevice;
  if (!moving && !WITHOUT_RING.includes(name)) await stood(` at ${name}`);
  writeFileSync(join(pictures, file), await (moving ? tv.picture() : tv.still()));
  say(file);
};

async function walk(at: Stand, tv: VirtualDevice): Promise<void> {
  const { mock, port } = at;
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
  if (o.only === 'pages') return pages(at, tv, press, idOf);
  if (o.only === 'own') return own(mock, tv, press);
  if (o.only === 'spoken') return spoken(mock, tv, press);
  if (o.only === 'rules') return rules(at, tv, press);
  if (o.only === 'row') {
    // Below what was started and what comes next.
    await press('DOWN DOWN DOWN');
    return allOfARow(tv, press);
  }
  if (o.only === 'redirects') return redirects(at, press);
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
  await press('DOWN DOWN DOWN DOWN SELECT');
  await show('account');
  await press('DOWN SELECT RIGHT');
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
  // Something between the television and Jellyfin sends the sign-in elsewhere.
  const other = await stranger();
  mock.elsewhere.set('POST /Users/AuthenticateByName', other.here);
  await press(DONE, 'POST /Users/AuthenticateByName');
  await until('the sign-in was sent on', () => other.heard.length > 0, 10).catch(() => say('a sign-in is not sent on'));
  say(`a redirected sign-in: ${other.heard.map((h) => `${h.what}, ${h.password ? 'with' : 'without'} the password`).join('; ') || 'nothing arrived'}`);
  await wait(800);
  await show('sign-in-sent-elsewhere');
  mock.elsewhere.clear();
  await other.stop();
  await press('DOWN SELECT', 'POST /Users/AuthenticateByName');
  await wait(800);
  await show('wrong-password');
  await press('UP');
  await press('SELECT');
  await wait(1000);
  // "Clear" first: down to its row, all the way to the right.
  await press('DOWN DOWN DOWN RIGHT RIGHT RIGHT RIGHT RIGHT SELECT');
  await tv.type(MOCK_USER.password);
  const second = mock.writes.length;
  await press('DOWN SELECT', 'GET /Items');
  await wait(3000);
  await press('RIGHT RIGHT SELECT');
  const favourite = () => mock.writes.slice(second).find((w) => w.route === 'POST /UserFavoriteItems/{itemId}');
  await until('it is a favourite on Jellyfin', () => favourite() !== undefined);
  // Another one each day.
  const suggested = favourite()?.path.split('/').at(-1) ?? '';
  await show('on-my-list');
  if (small) {
    await play(mock, tv, press, idOf, suggested);
    await press('BACK');
    await wait(500);
    await pages(at, tv, press, idOf, suggested === idOf('Winter Observatory'));
    await wait(500);
    await rules(at, tv, press);
    await spoken(mock, tv, press);
    await own(mock, tv, press);
    await redirects(at, press);
    tokenStaysOut(mock);
  }

  const before = mock.requests.length;
  await tv.again(APP);
  await until('the library is read', () => asked('GET /Items', before));
  assert(!asked('POST /Users/', before), 'started again, the app is still signed in');
  await wait(1500);
  await show('started-again');
  await press('LEFT DOWN DOWN DOWN DOWN SELECT');
  await wait(500);
  // Nothing was watched any more, so there is only the way out.
  await press(small ? 'SELECT RIGHT SELECT' : 'DOWN SELECT RIGHT SELECT');
  await wait(500);
  const out = mock.requests.length;
  await tv.again(APP);
  await wait(3000);
  await show('signed-out-again');
  assert.equal(mock.requests.length, out, 'signed out, the app has nothing to ask Jellyfin with');
}

type Press = (keys: string, route?: string) => Promise<void>;
/** After everything that played. */
function tokenStaysOut(mock: MockJellyfin): void {
  // The token was in the address of each stream. Vega's log must not have it.
  const token = mock.requests.find((r) => r.query['ApiKey'])?.query['ApiKey'] ?? '';
  assert(/^[0-9a-f]{32}$/.test(token));
  const lines = log.split('\n');
  const withIt = lines.filter((l) => l.includes(token)).length;
  say(`the device's log has ${lines.length} lines, and the token in ${withIt} of them`);
  assert(lines.some((l) => l.includes('com.jellymind.tv')), 'the log could not be read');
  assert.equal(withIt, 0, 'the log of the device holds the token');
}

/** Search, the guide, My list and what leads there. `saved` says that Winter Observatory is on the list already. Starts on Home, with the suggestion in focus, and ends there. */
async function pages(at: Stand, tv: VirtualDevice, press: Press, idOf: (name: string) => string, saved = false): Promise<void> {
  const { mock } = at;
  /** The titles whose video was asked for, one after the other. */
  const played = (since: number) => {
    const ids = mock.requests.slice(since).flatMap((r) => /^\/Videos\/([^/]+)\/stream$/.exec(r.path)?.[1] ?? []);
    return ids.filter((id, i) => id !== ids[i - 1]).map((id) => mock.titles.find((t) => t.Id === id)?.Name ?? id);
  };
  const find = async (text: string) => {
    await press('SELECT');
    await wait(1000);
    await tv.type(text);
    await tv.press(DONE);
    await wait(2500);
  };
  // Names below are of the usual library. In a big one it is how long things take that matters.
  if (o.titles !== undefined) {
    await press('LEFT DOWN DOWN SELECT');
    for (const seconds of [1, 2, 4]) {
      await wait(1000 * seconds);
      await show('guide-of-many', true);
    }
    await press('BACK LEFT DOWN SELECT');
    await find('winter');
    await show('search-of-many');
    return press('BACK');
  }
  await press('LEFT DOWN SELECT');
  await wait(800);
  await show('search');
  await find('winter');
  await show('search-results');
  await press('DOWN');
  await show('search-result');
  await press('SELECT');
  await wait(1200);
  // On some days it is the suggestion that was saved from Home. A second press would take it off the list.
  await press(saved ? 'RIGHT RIGHT SELECT' : 'RIGHT SELECT RIGHT SELECT');
  await wait(1200);
  await show('saved-from-search');
  await press('BACK');
  await show('back-in-search');
  await ownChannel(tv, press);
  // Without the JellyMind server the app looks through what it has read.
  await at.away();
  await press('LEFT');
  await find('zzz');
  await show('search-without-server-nothing');
  await press('DOWN SELECT');
  await wait(1500);
  await show('search-without-server');
  // A channel is kept on the server, so there is none without it.
  await press('UP UP RIGHT SELECT');
  await wait(2500);
  await show('no-channel-without-server');
  await at.back();
  await press('BACK');
  await wait(500);

  // A channel from a title, played into its second title.
  await press('LEFT DOWN SELECT');
  await wait(800);
  await find('winter');
  await press('DOWN SELECT');
  await wait(1200);
  await press('RIGHT RIGHT RIGHT SELECT');
  await wait(500);
  await press('DOWN RIGHT RIGHT SELECT');
  await wait(3500);
  await show('channel-from-a-title');
  let since = mock.requests.length;
  await press('SELECT', '/stream');
  await wait(4000);
  await press('UP');
  await show('channel-plays', true);
  const forward = Array(14).fill('FASTFORWARD').join(' ');
  await press(forward);
  await wait(4500);
  await show('channel-countdown', true);
  await until('the channel goes on', () => played(since).length === 2, 25);
  say(`played ${played(since).join(', then ')}`);
  await wait(4000);
  await press('UP');
  await show('channel-second-title', true);
  await press('BACK');
  await wait(3500);
  await show('guide-after-playing');
  // To the top of the guide, and on to its search.
  await press('UP UP UP UP UP UP');
  await show('guide-search');
  // The channel made above. The automatic ones change with what was watched.
  await find('winter');
  await show('guide-found');
  await press('DOWN');
  await show('guide-found-row');
  await press('BACK BACK BACK');
  await wait(800);

  await press('LEFT DOWN DOWN SELECT');
  await wait(2500);
  await show('guide');
  await press('RIGHT RIGHT DOWN');
  await show('guide-second-row');
  await press('BACK');
  await wait(500);

  // An episode by itself, and a playlist of JellyMind's own, from another device while this app was away.
  await at.keep(
    { kind: 'later', id: idOf('Frost Line'), value: { rank: Date.now() } },
    { kind: 'list', id: 'f'.repeat(32), value: { kind: 'playlist', title: 'For a rainy day', items: [idOf('Night Ferry'), idOf('Kite Season')] } },
  );
  await press('HOMEPAGE');
  await wait(1500);
  await tv.return(APP);
  await wait(4000);
  await press('LEFT DOWN DOWN DOWN SELECT');
  await wait(1000);
  await show('my-list');
  await press('DOWN');
  await show('watch-later');
  await press('SELECT');
  await wait(1200);
  await press('RIGHT RIGHT SELECT');
  await wait(1500);
  await press('BACK');
  await wait(1000);
  await show('watch-later-without-it');
  await press('SELECT');
  await wait(1200);
  await show('one-episode');
  await press('BACK');
  await press('DOWN');
  await show('my-playlists');
  await press('BACK');
  await wait(800);

  // The card of a show moves when its episode is over. The focus goes with it.
  await show('home-before-an-episode');
  since = mock.requests.length;
  await press('DOWN DOWN');
  await press('RIGHT SELECT', '/stream');
  await wait(4000);
  await press(forward);
  // The last second can take a while to come. In read-only nobody is told of the end.
  if (o.only) await wait(7500);
  else await until('it is over', () => mock.requests.slice(since).some((q) => q.route === 'POST /Sessions/Playing/Stopped'));
  await wait(500);
  await show('episode-countdown', true);
  await press('RIGHT SELECT SELECT');
  await wait(4000);
  assert.equal(played(since).length, 1, 'the next episode started, though it was declined');
  await show('home-after-an-episode');
  // The recommended titles, which are more than fit. The queue is above them, unless its one episode was the one just played.
  await press(!o.only && played(since)[0] === 'Frost Line' ? 'DOWN' : 'DOWN DOWN');
  await allOfARow(tv, press);
  await press('BACK');
  await wait(800);
  await show('back-at-the-end-of-the-row');
  // Left behind, the row goes back to its start.
  await press('UP');
  await wait(1200);
  await show('a-row-that-was-left');
  await press('DOWN');
  await wait(600);
  await show('that-row-from-its-start');
  await press('BACK');
}

/** Everything in a row, narrowed down and whole again. Starts in the row, and ends on the page with all of it. */
async function allOfARow(tv: VirtualDevice, press: Press): Promise<void> {
  await press(Array(12).fill('RIGHT').join(' '));
  await show('end-of-a-row');
  await press('SELECT');
  await wait(1000);
  await show('see-all');
  await press('DOWN RIGHT');
  await show('see-all-further-down');
  // Only some of them, by more words.
  await press('UP UP');
  await press('SELECT');
  await wait(1000);
  await tv.type('comedy');
  await tv.press(DONE);
  await wait(2500);
  await show('see-all-narrowed');
  await press('DOWN');
  await show('see-all-part-of-it');
  await press('UP');
  await show('see-all-narrow-again');
  await press('DOWN');
  await press('SELECT');
  await wait(1500);
  await show('see-all-without-it');
}
/** A channel from a search, with another name, and its end. Starts on a search with results, in the first of them, and ends beside its text. */
async function ownChannel(tv: VirtualDevice, press: Press): Promise<void> {
  await press('UP RIGHT');
  await show('search-make-a-channel');
  await press('SELECT');
  await wait(4000);
  await show('channel-from-a-search');
  // Past the last of what plays.
  await press('RIGHT RIGHT RIGHT RIGHT');
  await show('guide-change-a-channel');
  await press('SELECT');
  await wait(1000);
  await show('own-channel');
  await press('SELECT');
  await wait(1000);
  await tv.type('2');
  await tv.press(DONE);
  await wait(2000);
  await show('own-channel-renamed');
  // What it starts from stays. How much joins it, and what does not, can be changed.
  await press('DOWN SELECT');
  await wait(1500);
  await show('own-channel-fills-itself');
  await press('DOWN DOWN DOWN SELECT');
  await show('own-channel-leave-out');
  await press('BACK');
  await wait(500);
  await show('own-channel-again');
  await press('RIGHT SELECT');
  await wait(500);
  await show('own-channel-question');
  await press('SELECT');
  await wait(500);
  await show('own-channel-kept');
  await press('BACK');
  await wait(2500);
  await show('guide-with-the-new-name');
  await press('RIGHT RIGHT RIGHT RIGHT SELECT');
  await wait(1000);
  await stood();
  await press('DOWN RIGHT SELECT');
  await wait(500);
  await press('RIGHT SELECT');
  await wait(2000);
  // The focus is on the channel that has its place now.
  await show('guide-after-deleting');
  await press('BACK');
  await wait(800);
}

/**
 * A channel from rules, changed and deleted again, and a search that leaves things out and is narrowed down. Starts on
 * Home, with the suggestion in focus, and ends there.
 */
async function rules(at: Stand, tv: VirtualDevice, press: Press): Promise<void> {
  /** One key until it leads no further. */
  const along = async (key: string, most = 5) => {
    for (let was = await stood(), i = 0; i < most; i++) {
      await press(key);
      await wait(200);
      const now = await stood();
      if (now.x === was.x && now.y === was.y) return;
      was = now;
    }
  };
  const before = (await at.channels()).length;
  await press('LEFT DOWN DOWN SELECT');
  await wait(2500);
  await stood();
  await press('UP');
  await along('RIGHT');
  await show('guide-new-channel');
  await press('SELECT');
  await wait(1000);
  await show('rules');
  await press('DOWN RIGHT RIGHT SELECT');
  await show('rules-type');
  // Back to the line, and from there Select leads to its choices: Comedy, and Drama below it.
  await press('LEFT LEFT DOWN SELECT');
  await press('DOWN RIGHT SELECT DOWN SELECT');
  await show('rules-genres');
  await press('LEFT LEFT DOWN SELECT');
  await press('DOWN RIGHT SELECT');
  await show('rules-leave-out');
  await press('LEFT LEFT DOWN');
  await show('rules-year');
  await press('DOWN');
  await show('rules-rating');
  // Every film left is as long as the others, so there is no line for that.
  await press('DOWN SELECT');
  await wait(500);
  await show('rules-unwatched');
  await press('DOWN DOWN');
  await wait(500);
  await show('rules-save');
  await press('SELECT');
  await wait(3500);
  await show('guide-with-rules');
  const made = (await at.channels()).filter((c) => c.rules);
  say(`kept: ${JSON.stringify(made.map(({ title, rules: r, notGenres, unwatched }) => ({ title, rules: r, notGenres, unwatched })))}`);
  assert.equal((await at.channels()).length, before + 1);
  assert.deepEqual(made.map((c) => [c.rules?.type, c.rules?.genres, c.rules?.anyGenre, c.notGenres, c.unwatched]), [['Movie', ['Comedy', 'Drama'], true, ['Romance'], true]]);
  await press('RIGHT RIGHT RIGHT RIGHT SELECT');
  await wait(1000);
  await show('rules-own-channel');
  await press('DOWN SELECT');
  await wait(1000);
  await show('rules-change');
  await press('DOWN RIGHT SELECT');
  await wait(500);
  await show('rules-changed');
  // Without saving, nothing of that stays.
  await press('BACK');
  await show('rules-not-saved', true);
  await stood();
  assert.equal((await at.channels()).find((c) => c.rules)?.rules?.type, 'Movie');
  await press('RIGHT SELECT');
  await wait(500);
  await stood();
  await press('RIGHT SELECT');
  await wait(2500);
  await show('guide-after-deleting-rules');
  assert.equal((await at.channels()).length, before);
  await press('BACK');
  await wait(800);
  await stood();

  await press('LEFT DOWN SELECT');
  await wait(800);
  await press('SELECT');
  await wait(1000);
  await tv.type('movies without romance or mara voss and not too dark');
  await tv.press(DONE);
  await wait(3000);
  await show('search-leaving-out');
  await press('DOWN RIGHT');
  await show('search-left-out-part');
  await press('UP');
  await along('RIGHT');
  await show('search-narrow');
  await press('SELECT');
  await wait(1000);
  await tv.type('comedy');
  await tv.press(DONE);
  await wait(2500);
  await show('search-narrowed');
  await press('DOWN RIGHT SELECT');
  await wait(2500);
  await show('search-less-left-out');
  await press('BACK');
  await wait(800);
  await stood();
}

/** Another server than the one the app was told of. What comes here is counted, and never written down. */
async function stranger(): Promise<{ here: string; heard: { what: string; token: boolean; password: boolean }[]; stop(): Promise<void> }> {
  const heard: { what: string; token: boolean; password: boolean }[] = [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d)).on('end', () => {
      const [path, query] = (req.url ?? '').split('?');
      heard.push({ what: `${req.method} ${path}`, token: /token/i.test(req.headers.authorization ?? '') || /api_?key=/i.test(query ?? ''), password: /"Pw"/.test(Buffer.concat(parts).toString('utf8')) });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"Items":[],"TotalRecordCount":0}');
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    // As the device sees this machine. Another port is another server.
    here: `http://10.0.2.2:${(server.address() as AddressInfo).port}`, heard,
    stop: () => new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}
/** Whether the sign-in goes along when Jellyfin answers a read with a redirect. Starts on Home and ends there. */
async function redirects({ mock }: Stand, press: Press): Promise<void> {
  const other = await stranger();
  try {
    mock.elsewhere.set('GET /Items', other.here);
    await press('RIGHT SELECT', 'GET /Items');
    await until('the app went where it was sent', () => other.heard.length > 0, 10).catch(() => say('the app does not go where it is sent'));
    await wait(1500);
    await show('sent-elsewhere', true);
    say(`redirected reads: ${other.heard.map((h) => `${h.what}, ${h.token ? 'with' : 'without'} the sign-in`).join('; ') || 'none arrived'}`);
    assert(!other.heard.some((h) => h.token), 'the sign-in was sent along to another server');
  } finally {
    mock.elsewhere.clear();
    await other.stop();
  }
  await press('BACK');
  await wait(800);
  await stood();
}

/** What the viewer thinks of titles. Starts on Home, with the suggestion in focus, and ends there with nothing watched any more. */
async function own(mock: MockJellyfin, tv: VirtualDevice, press: Press): Promise<void> {
  const readOnly = o.only !== undefined;
  const written = (since: number) => mock.writes.slice(since).map((w) => w.route);
  let since = mock.writes.length;
  // The page of the suggestion, and what is behind its last button.
  await press('RIGHT SELECT');
  await wait(1200);
  await press('RIGHT RIGHT RIGHT SELECT');
  await wait(500);
  await show('more');
  await press('RIGHT SELECT');
  await wait(1200);
  await show('rated');
  await press('SELECT');
  await wait(1200);
  await show('rating-taken-away');
  await press('DOWN RIGHT SELECT');
  await wait(1200);
  await show('not-interested');
  assert.deepEqual(written(since), [], 'Jellyfin was told what the viewer thinks of a title');
  await press('BACK');
  await wait(500);
  await show('film-left-out');
  await press('BACK');
  await wait(800);
  await show('home-without-it');
  await press('LEFT LEFT DOWN DOWN DOWN DOWN SELECT');
  await wait(500);
  await show('account-with-left-out');
  await press('SELECT');
  await wait(500);
  await show('left-out');
  await press('SELECT');
  await wait(1200);
  await press('RIGHT RIGHT RIGHT SELECT');
  await wait(1200);
  await show('suggested-again');
  await press('BACK BACK BACK');
  await wait(800);

  since = mock.writes.length;
  await press('LEFT RIGHT SELECT');
  await wait(1200);
  await press('RIGHT RIGHT RIGHT SELECT');
  await wait(500);
  await press('DOWN SELECT');
  await wait(1200);
  await show('marked-as-watched');
  assert.deepEqual(written(since), readOnly ? [] : ['POST /UserPlayedItems/{itemId}']);
  await press('BACK BACK');
  await wait(800);
  await show('home-after-marking');

  // An episode, from the page of its show.
  await press('DOWN DOWN MENU');
  await wait(1200);
  await press('DOWN DOWN');
  await show('episode-in-its-show');
  await press('MENU');
  await wait(1200);
  await press('RIGHT RIGHT RIGHT RIGHT RIGHT SELECT');
  await wait(500);
  await show('more-of-an-episode');
  await press('BACK BACK BACK');
  await press('BACK');
  await wait(500);

  // A request in words, and then with less of it.
  await press('LEFT DOWN SELECT');
  await wait(800);
  await press('DOWN DOWN DOWN SELECT');
  await wait(3000);
  await show('search-understood');
  await press('DOWN');
  await show('search-part-of-it');
  await press('SELECT');
  await wait(2000);
  await show('search-with-less');
  await press('BACK');
  await wait(500);

  since = mock.writes.length;
  await press('LEFT DOWN DOWN DOWN DOWN SELECT');
  await wait(500);
  await show('account-with-history');
  await press('SELECT');
  await wait(1200);
  await show('history');
  await press('RIGHT');
  await show('history-second');
  await press('SELECT');
  await wait(500);
  await show('history-question');
  await press('SELECT');
  await wait(1200);
  await show('history-kept');
  assert.deepEqual(written(since), [], 'a title was taken out though it was kept');
  await press('SELECT');
  await wait(500);
  await press('RIGHT SELECT');
  await wait(3500);
  // The focus is on the title that has its place now.
  await show('history-without-it');
  assert.deepEqual(written(since), readOnly ? [] : ['DELETE /UserPlayedItems/{itemId}']);
  // The last of the list has none after it, so the one before gets the focus.
  await press('RIGHT RIGHT RIGHT RIGHT RIGHT RIGHT');
  await press('SELECT');
  await wait(500);
  await press('RIGHT SELECT');
  await wait(3500);
  await show('history-without-the-last');
  await press('BACK');
  await wait(500);
  since = mock.writes.length;
  await press('RIGHT SELECT');
  await wait(300);
  await show('clear-history');
  await press('RIGHT SELECT');
  await wait(3000);
  await show('history-cleared');
  const cleared = written(since);
  assert(readOnly ? !cleared.length : cleared.length > 0 && cleared.every((r) => r === 'DELETE /UserPlayedItems/{itemId}'), `cleared with ${cleared.join(', ')}`);
  await press('BACK');
  await wait(800);
  await show('home-without-history');
}

/**
 * What a screen reader is given. The virtual device has no voice, but its Text Banner writes at the bottom of the
 * screen what stands under the focus, out of the same source. Starts on Home and ends there.
 */
async function spoken(mock: MockJellyfin, tv: VirtualDevice, press: Press): Promise<void> {
  const banner = async () => {
    await tv.hold('FASTFORWARD', 'REWIND');
    await wait(2500);
  };
  await banner();
  // Its own explanation comes first, with "OK" on the right. On a busy computer that takes a while, and keys pressed before it go to the app.
  await wait(6000);
  await press('RIGHT SELECT');
  await wait(1500);
  try {
    await show('spoken-home');
    await press('DOWN');
    await wait(600);
    await show('spoken-card');
    await press('MENU');
    await wait(1500);
    await show('spoken-title');
    await press('RIGHT RIGHT RIGHT RIGHT SELECT');
    await wait(800);
    await show('spoken-star');
    await press('RIGHT SELECT');
    await wait(1000);
    await show('spoken-rated');
    await press('SELECT BACK');
    await wait(500);
    await press('BACK LEFT');
    await wait(600);
    await show('spoken-menu');
    await press('DOWN SELECT');
    await wait(1000);
    await show('spoken-field');
    await press('BACK LEFT DOWN DOWN SELECT');
    await wait(3000);
    await show('spoken-channel');
    await press('BACK');
    await wait(500);
    await press('SELECT', '/hls1/');
    await wait(6000);
    await show('spoken-player', true);
    await press('DOWN DOWN');
    await wait(700);
    await show('spoken-player-button', true);
    await press('SELECT');
    await wait(700);
    await show('spoken-track', true);
    if (o.only) {
      // Each of these presses is a jump of its own. Piled up, they once hung Vega's player and lost the app.
      const before = mock.requests.length;
      await press(`BACK UP ${Array(34).fill('RIGHT').join(' ')}`);
      await until('the end is reached', () => mock.requests.slice(before).some((r) => r.route === 'DELETE /Videos/ActiveEncodings'), 20);
      await wait(1500);
      await show('spoken-countdown', true);
      await press('RIGHT SELECT SELECT');
    } else await press('BACK BACK');
    await wait(2500);
    await press('BACK');
    await wait(500);
  } finally {
    // The device keeps it for the next time.
    await banner();
  }
  await show('without-the-banner');
}

/** Everything about playing that Jellyfin can see, with read-only off. Starts on Home, with the title `suggested` on top. */
async function play(mock: MockJellyfin, tv: VirtualDevice, press: Press, idOf: (name: string) => string, suggested: string): Promise<void> {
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
  const name = mock.titles.find((t) => t.Id === suggested)?.Name ?? '';
  const usual = mock.files.get(suggested);
  const silent = mock.files.get(idOf('Cold Pier'));
  assert(silent);
  mock.files.set(suggested, silent);
  await press('SELECT', `${suggested}/stream`);
  await wait(2000);
  await show('opening', true);
  await wait(32_000);
  await show('never-starts');
  assert.deepEqual([told('/Playing', name, since), told('/Stopped', name, since)], [[], []]);
  if (usual) mock.files.set(suggested, usual);
  else mock.files.delete(suggested);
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
