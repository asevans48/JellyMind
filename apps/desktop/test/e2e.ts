/**
 * Drives the built app against the mock server.
 *   node test/e2e.ts [signed-in|read-only|endings|channels|updates|remote|voice|screen-reader|all] [screenshot folder]
 * The parts share nothing, so they can run at the same time.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { MockJellyfin, SITCOMS } from '@jellymind/jellyfin-mock';
import { atTheEnd, essentials, launch, moving } from './app.ts';
import { dvdRip } from './sample.ts';
import { alike, faults, tree } from './tree.ts';

/** For the JellyMind server of the remote part. A free one each time, so that two copies of this test can run on one machine. */
const SERVER_PORT = await new Promise<number>((found, failed) => {
  const probe = createServer().once('error', failed).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => found(port));
  });
});

const [, , part = 'all', shots] = process.argv;
assert(['signed-in', 'read-only', 'endings', 'channels', 'updates', 'remote', 'voice', 'screen-reader', 'all'].includes(part));
if (shots) mkdirSync(shots, { recursive: true });
const mock = await new MockJellyfin({ media: dvdRip() }).start();
/** One that beeps by itself. */
const MICROPHONE = ['--use-fake-device-for-media-stream'];
let { app, page, data, problems } = await launch({}, undefined, part === 'screen-reader' ? MICROPHONE : []);
const all = [...problems];
/**
 * Why nobody is signed in: what the form holds, and what the mock was asked and answers. Nothing while the form is not shown,
 * and nothing of passwords or keys.
 */
const connecting = async (): Promise<string> => {
  const username = page.getByLabel('Username');
  if (!(await username.isVisible())) return '';
  const typed = [await page.getByLabel('Server address').inputValue({ timeout: 1000 }).catch(() => 'not shown'), await username.inputValue()];
  const asked = mock.requests.slice(-8).map((r) => r.route);
  const r = await fetch(`${mock.url}/Users`, { headers: { Authorization: 'MediaBrowser Token="mock-api-key"' } });
  const names = r.ok ? ((await r.json()) as { Name: string }[]).map((u) => u.Name).join(', ') : `an error (${r.status})`;
  return [
    `the sign-in form: address “${typed[0]}”, username “${typed[1]}”`, `the mock at ${mock.url} was last asked: ${asked.join(', ') || 'nothing'}`, `its users now: ${names}`,
  ].map((l) => `      ${l}`).join('\n');
};
const explained = new Set<unknown>();
/** Says and pictures what the app shows at a failure, once. A step that opens a second app calls it before closing that one, as the first has nothing to do with the failure. */
const explain = async (e: unknown) => {
  if (explained.has(e)) return;
  explained.add(e);
  console.log(await essentials(app, page));
  const form = await Promise.race([connecting(), new Promise<string>((r) => setTimeout(r, 5000, ''))]).catch((x: Error) => x.message);
  if (form) console.log(form);
  // A window that has closed cannot be pictured, and that must not hide what went wrong.
  if (shots) await page.screenshot({ path: join(shots, 'failure.png') }).catch(() => console.log('      no picture: the window could not be pictured'));
};
const step = async (name: string, f: () => Promise<unknown>) => {
  try {
    await f();
    console.log(`ok    ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}`);
    await explain(e);
    throw e;
  }
};
const shot = async (name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const button = (name: string | RegExp, exact = true) => page.getByRole('button', typeof name === 'string' ? { name, exact } : { name });
const tab = (name: string) => page.locator('.nav-tabs').getByRole('button', { name }).click();
const positionText = async () => (await page.locator('.scrub span').first().textContent()) ?? '';
const secondsShown = async () => (await positionText()).split(':').reduce((s, x) => s * 60 + Number(x), 0);
/** What is under a point of the window, in words. */
const under = (point: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const e = document.elementFromPoint(x, y);
  return `${e?.tagName.toLowerCase()} ${e?.getAttribute('aria-label') ?? e?.className ?? ''}`.trim();
}, point);
/** Clicks the bar as a person does, who sees it before pressing. */
const clickBar = async (fraction: number) => {
  const bar = await page.getByLabel('Position').boundingBox();
  assert(bar);
  const point = { x: bar.x + bar.width * fraction, y: bar.y + bar.height / 2 };
  await page.mouse.move(point.x, point.y - 3);
  for (let tries = 0; (await under(point)) !== 'input Position'; tries++) {
    assert(tries < 50, `the mouse is over the bar, but what is there is: ${await under(point)}`);
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => addEventListener('pointerdown', (e) => {
    const on = e.target as Element;
    Object.assign(globalThis, { pressed: `${on.tagName.toLowerCase()} ${on.getAttribute('aria-label') ?? on.className}`.trim() });
  }, { capture: true, once: true }));
  await page.mouse.click(point.x, point.y);
};
const toTheEnd = async () => {
  // Held on to, to see afterwards what became of it.
  await page.evaluate(() => Object.assign(globalThis, { before: document.querySelector('video') }));
  await clickBar(0.992);
  // Told apart from an end that does not come. The end itself can be there already.
  await page.waitForFunction(() => {
    const shown = document.querySelector('.scrub span')?.textContent ?? '';
    return !!document.querySelector('.end') || shown.split(':').reduce((t, x) => t * 60 + Number(x), 0) >= 390;
  }).catch(async () => {
    const pressed = await page.evaluate(() => (globalThis as unknown as { pressed?: string }).pressed);
    assert.fail(`the click on the bar did not move the position. It landed on: ${pressed ?? 'nothing'}`);
  });
  // Otherwise ffmpeg goes on for the old one until the browser drops it, which can take as long as the new one needs to start.
  const kept = await page.evaluate(() => (globalThis as unknown as { before?: HTMLVideoElement }).before?.hasAttribute('src'));
  assert.equal(kept, false, 'the player did not let go of the video from before the jump');
};
const connectReadOnly = async (url = mock.url) => {
  await page.getByText('API key, for playlists').click();
  const fields = [['Server address', url], ['Username', 'demo'], ['API key', 'mock-api-key']] as const;
  const field = (name: string) => page.getByLabel(name, { exact: true });
  for (const [name, text] of fields) await field(name).fill(text);
  // What somebody types at this computer can land in a window that has the keyboard, and then "demo" is no user any more.
  for (const [name, text] of fields) assert(await field(name).inputValue() === text, `“${name}” does not hold what the test put there: something else typed into the window, or emptied it`);
  await button('Sign in').click();
};
const job = async (text: string) => {
  await tab('Console');
  await page.getByLabel('What should be done').fill(text);
  await page.keyboard.press('Enter');
  return page.getByRole('article', { name: text, exact: true }).first();
};
const clearing = async (count: string | RegExp) => {
  await button('Settings').click();
  await shot('settings-history');
  await button('See or clear watch history').click();
  await button('Clear history').click();
  await button(/^Choose all/).click();
  const bar = page.getByRole('group', { name: 'Clear history' });
  await bar.getByText(count).waitFor();
  await bar.getByRole('button', { name: 'Clear', exact: true }).click();
  return bar;
};
/** A sentence as the speech model takes it: from the Mac's voice, or a file made before with another system's. */
const spoken = (text: string): Buffer | undefined => {
  let file = process.env['JELLYMIND_TEST_SPEECH'];
  if (!file && process.platform === 'darwin') {
    file = join(data, 'spoken.wav');
    execFileSync('say', ['-v', 'Samantha', '-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', text]);
  }
  if (!file) return undefined;
  const wav = readFileSync(file);
  return wav.subarray(wav.indexOf('data') + 8);
};
const state = (task: ReturnType<typeof page.locator>, words: string) => task.getByRole('status').filter({ hasText: words }).waitFor();
const writes = (route: string) => mock.writes.filter((r) => r.route === route);

try {
  if (part === 'signed-in' || part === 'all') {
  await step('a wrong username is explained, and an address needs no http', async () => {
    await page.getByLabel('Server address').fill(mock.url.replace('http://', ''));
    await page.getByLabel('Username').fill('nobody');
    await page.getByText('API key, for playlists').click();
    await page.getByLabel('API key', { exact: true }).fill('mock-api-key');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'not a user on this server' }).waitFor();
    assert.equal(await page.getByLabel('Username').inputValue(), 'nobody');
  });
  await step('a wrong password is explained', async () => {
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await shot('connect');
    await page.getByRole('switch').click();
    await page.getByLabel('Password').fill('wrong');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'did not accept' }).waitFor();
    await page.getByLabel('API key', { exact: true }).fill('wrong-key');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'did not accept that API key' }).waitFor();
    await page.getByLabel('API key', { exact: true }).fill('');
  });
  await step('Quick Connect signs in', async () => {
    await button('Use Quick Connect').click();
    const code = (await page.locator('.quick strong').textContent()) ?? '';
    mock.approveQuickConnect(code);
    await page.locator('.home h1').waitFor();
  });
  await step('disconnecting, then a password sign-in', async () => {
    await button('Settings').click();
    await button('Sign out').click();
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await page.getByRole('switch').click();
    await page.getByLabel('Password').fill('demo');
    await button('Sign in').click();
    await page.locator('.home h1').waitFor();
    await shot('home');
  });
  await step('a title is under a genre that only its tags name', async () => {
    await tab('Genres');
    await page.locator('.tile', { hasText: 'Western' }).click();
    await page.getByText('1 title · 1 unwatched · 1 added by JellyMind').waitFor();
    await page.locator('.grid .card-main').getByText('Second Sun', { exact: true }).first().click();
    await page.getByTitle('Added by JellyMind').getByText('Western').waitFor();
    await shot('added-genre');
  });
  await step('genres combine', async () => {
    await tab('Genres');
    await page.locator('.pick').nth(0).click();
    await page.locator('.pick').nth(1).click();
    await shot('genres');
    await button('Show titles').click();
    await page.locator('.page h1', { hasText: ' + ' }).waitFor();
    await shot('genre');
  });
  await step('movies are filtered in the sidebar, sorted both ways, and stay so on the way back', async () => {
    await tab('Movies');
    const names = () => page.locator('.grid .card-text strong').allTextContents();
    const side = page.getByRole('complementary', { name: 'Filters' });
    const pick = (name: string) => side.getByRole('checkbox', { name, exact: true }).click();
    const up = await names();
    await page.getByRole('button', { name: /^A to Z/ }).click();
    assert.deepEqual(await names(), up.toReversed());
    await page.getByLabel('Sort', { exact: true }).selectOption('rating');
    assert.equal((await names())[0], 'Monolith Nine');
    await page.getByRole('button', { name: /^Highest first/ }).click();
    assert.equal((await names())[0], 'Raincheck');
    await shot('sidebar');
    await pick('7.1 – 8');
    await pick('2010s');
    await pick('N');
    assert.deepEqual(await names(), ['Night Ferry']);
    await pick('S');
    assert.deepEqual(await names(), ['Night Ferry', 'Second Sun']);
    await shot('sidebar-filtered');
    await page.locator('.grid .card-main').first().click();
    await page.locator('.hero h1', { hasText: 'Night Ferry' }).waitFor();
    await button('Back').click();
    await page.getByRole('button', { name: /^Lowest first/ }).waitFor();
    assert.deepEqual(await names(), ['Night Ferry', 'Second Sun']);
    await button('Clear all').click();
    assert.equal((await names()).length, up.length);
  });
  let title = '';
  await step('search, open and save a movie', async () => {
    await tab('Movies');
    title = (await page.locator('.grid .card-text strong').first().textContent()) ?? '';
    await page.keyboard.press('/');
    await page.keyboard.type(title);
    await page.locator('.page h1', { hasText: 'Results' }).waitFor();
    await page.locator('.grid .card-main').first().click();
    await page.locator('.hero h1', { hasText: title }).waitFor();
    await page.locator('.hero').getByRole('button', { name: 'Add to list' }).click();
    await page.locator('.toast', { hasText: 'added' }).waitFor();
    await page.locator('.facts').waitFor();
    await shot('movie');
    await tab('My list');
    await page.locator('.grid', { hasText: title }).waitFor();
    assert.equal(writes('POST /UserFavoriteItems/{itemId}').length, 1);
    await shot('mylist');
  });
  await step('search understands descriptions and names', async () => {
    const results = async (text: string) => {
      await page.getByLabel('Search', { exact: true }).fill(text);
      await page.locator('main[aria-busy="false"] h1', { hasText: text }).waitFor();
      return page.locator('.grid').first().locator('.card-text strong').allTextContents();
    };
    await button('Settings').click();
    await page.getByText(/can be found by name or by what they are about/).waitFor({ timeout: 40_000 });
    await shot('settings-search');
    const boat = await results('an empty ship drifting with nobody on board');
    assert(boat.slice(0, 3).includes('Low Tide'), boat.slice(0, 5).join(', '));
    await shot('search-meaning');
    assert.equal((await results('night fery'))[0], 'Night Ferry');
    assert.deepEqual((await results('mara voss')).slice(0, 2).toSorted(), ['Night Ferry', 'The Long Orbit']);
    await button('Remove With Mara Voss').waitFor();
    await page.locator('.grid .card-main').first().click();
    await page.getByRole('region', { name: 'More like this' }).waitFor();
    await tab('My list');
  });
  await step('an MPEG-2 movie plays', async () => {
    await page.locator('.grid .card-main', { hasText: title }).click();
    await button('Play').click();
    console.log(`      picture after ${await moving(page)} ms`);
  });
  await step('seeking and subtitles', async () => {
    await page.mouse.move(400, 300);
    await button('Audio and subtitles').click();
    await shot('player');
    await page.getByRole('radio', { name: 'English', exact: true }).click();
    await clickBar(0.5);
    console.log(`      picture after ${await moving(page)} ms`);
    const at = await secondsShown();
    assert(at > 190 && at < 215, `at ${at} s`);
    const cue = (await page.locator('.cue').textContent({ timeout: 15_000 })) ?? '';
    const said = Number(/at (\d+)/.exec(cue)?.[1]);
    const now = await secondsShown();
    assert(now >= said - 1 && now <= said + 4, `"${cue}" shown at ${now} s`);
    await shot('subtitles');
  });
  await step('keyboard: forward 30 seconds, pause, back out', async () => {
    const before = await secondsShown();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    await moving(page);
    const after = await secondsShown();
    assert(after >= before + 29 && after < before + 40, `${before} to ${after}`);
    await page.keyboard.press('Space');
    assert(await page.evaluate(() => document.querySelector('video')?.paused));
    await page.keyboard.press('Escape');
    await page.locator('.hero').getByRole('button', { name: 'Resume' }).waitFor();
  });
  await step('the movie is in Finish watching, and resumes', async () => {
    await tab('Home');
    const card = page.getByRole('region', { name: 'Finish watching' }).locator('.card-main', { hasText: title });
    await card.waitFor();
    await shot('home-after');
    await card.click();
    await moving(page);
    assert((await secondsShown()) > 200);
    await page.keyboard.press('Escape');
    assert.equal(writes('POST /Sessions/Playing').length, 2);
    assert.equal(writes('POST /Sessions/Playing/Stopped').length, 2);
  });
  await step('history is cleared on the server, after asking', async () => {
    await tab('Movies');
    await page.locator('.grid .card-main').last().click();
    await button('Mark as watched').click();
    await button('Mark as not watched').waitFor();
    const before = writes('DELETE /UserPlayedItems/{itemId}').length;
    const bar = await clearing('2 titles chosen');
    await bar.getByText('Clear 2 titles from your history?').waitFor();
    await shot('history');
    const [toast, sure] = await Promise.all([page.locator('.toast').first().boundingBox(), button('Clear them').boundingBox()]);
    assert(!toast || (sure && toast.y + toast.height <= sure.y), 'a notification covers the button');
    assert.equal(writes('DELETE /UserPlayedItems/{itemId}').length, before, 'it was cleared without asking');
    await button('Clear them').click();
    await page.getByText('Titles you watch will show up here.').waitFor();
    assert.equal(writes('DELETE /UserPlayedItems/{itemId}').length, before + 2);
    await tab('Home');
    await page.locator('.home h1').waitFor();
    assert.equal(await page.getByRole('region', { name: 'Finish watching' }).count(), 0);
  });
  await step('Watch later drops what is played to its end, with the server keeping the marks', async () => {
    await tab('Shows');
    await page.locator('.grid .card-main', { hasText: 'Hollow Pines' }).click();
    await page.locator('.hero').getByRole('button', { name: 'Watch later', exact: true }).click();
    await shot('show-page');
    await tab('Shows');
    await page.locator('.grid .card-main', { hasText: 'Signal North' }).click();
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Watch later: Thaw', exact: true }).click();
    await tab('Movies');
    await page.locator('.grid .card-main', { hasText: 'Glass Harbor' }).click();
    await page.locator('.hero').getByRole('button', { name: 'Watch later', exact: true }).click();
    const finish = async (row: string) => {
      await tab('My list');
      await page.getByRole('radio', { name: /^Watch later/ }).click();
      await button(new RegExp(`^Play ${row},`)).click();
      await moving(page);
      await toTheEnd();
      console.log(`      the end after ${await atTheEnd(app, page)} ms`);
      await page.keyboard.press('Escape');
    };
    await finish('Glass Harbor');
    await page.getByRole('radio', { name: 'Watch later 2' }).waitFor();
    await finish('Thaw');
    await page.getByRole('radio', { name: 'Watch later 1' }).waitFor();
    await page.getByText('3 episodes left').waitFor();
    await finish('Hollow Pines');
    await page.getByText('Next: S1 E2').waitFor();
    await page.getByText('2 episodes left').waitFor();
    await page.locator('.episode').getByRole('button', { name: 'Remove from Watch later' }).click();
    await page.getByText('Nothing to watch later yet').waitFor();
  });
  await step('collections and playlists open', async () => {
    await tab('Genres');
    await page.locator('.band', { hasText: 'From your server' }).locator('.tile').first().click();
    await page.locator('.list-head h1').waitFor();
    await page.locator('.grid .card').first().waitFor();
    await shot('collection');
    await tab('My list');
    await page.getByRole('radio', { name: /Playlists/ }).click();
    await page.getByText('Add an API key in Settings').waitFor();
  });
  await step('an API key added in Settings lists the playlists', async () => {
    await button('Settings').click();
    await button('Add an API key').click();
    await page.getByLabel('API key', { exact: true }).fill('wrong-key');
    await button('Save key').click();
    await page.getByRole('alert').filter({ hasText: 'did not accept that API key' }).waitFor();
    await page.getByLabel('API key', { exact: true }).fill('mock-api-key');
    await button('Save key').click();
    await button('Change API key').waitFor();
    await shot('server-settings');
    await tab('My list');
    await page.getByRole('radio', { name: /Playlists/ }).click();
    await page.locator('.tiles .tile').first().waitFor();
  });
  await step('a job typed in the search box makes a playlist on the server, once it is approved', async () => {
    const text = 'create a playlist called Laughs with comedy movies';
    await page.getByLabel('Search', { exact: true }).fill(text);
    await page.keyboard.press('Enter');
    const task = page.getByRole('article', { name: text });
    await state(task, 'Waiting for you');
    assert.equal(mock.contents('Laughs'), undefined, 'it was made without asking');
    await task.getByRole('button', { name: 'Save changes' }).click();
    await state(task, 'Done');
    assert.equal(mock.contents('Laughs')?.length, 4);
    const gone = await job('delete Laughs');
    await state(gone, 'Waiting for you');
    await gone.getByRole('button', { name: 'Save changes' }).click();
    await state(gone, 'Done');
    assert.equal(mock.contents('Laughs'), undefined);
  });
  all.push(...problems);
  await app.close();
  await step('reopening remembers the sign-in', async () => {
    ({ app, page, problems } = await launch({}, data));
    await page.locator('.home h1').waitFor();
    await tab('My list');
    await page.getByRole('radio', { name: /Playlists/ }).click();
    await page.locator('.tiles .tile').first().waitFor();
    await button('Settings').click();
    await button('Sign out').click();
  });
  await step('without "Remember me", closing the app signs out', async () => {
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('demo');
    await page.getByLabel('Remember me').click();
    await button('Sign in').click();
    await page.locator('.home h1').waitFor();
    all.push(...problems);
    await app.close();
    ({ app, page, problems } = await launch({}, data));
    await page.getByLabel('Server address').waitFor();
  });
  }
  if (part === 'read-only' || part === 'all') {
  const before = mock.writes.length;
  await step('read-only: playlists open, saving stays on this device', async () => {
    await connectReadOnly();
    await page.locator('.hero').getByRole('button', { name: /(Add to|Remove from) list/ }).click();
    await page.locator('.toast').waitFor();
    await tab('My list');
    await page.getByRole('radio', { name: /Playlists/ }).click();
    await page.locator('.tiles .tile').first().click();
    await page.locator('.episode').first().waitFor();
    await shot('playlist');
    await button('Play all').click();
    await moving(page);
    await page.keyboard.press('Escape');
    await button('Settings').click();
    await button(/^Clear \d+ change/).waitFor();
    await shot('settings');
    assert.equal(mock.writes.length, before);
  });
  await step('read-only: history is cleared on this device', async () => {
    await tab('Movies');
    await page.locator('.grid .card-main').last().click();
    await button('Mark as watched').click();
    await button('Mark as not watched').waitFor();
    const bar = await clearing(/titles? chosen/);
    await bar.getByText('on this device only').waitFor();
    await button('Clear them').click();
    await page.getByText('Titles you watch will show up here.').waitFor();
    assert.equal(mock.writes.length, before);
  });
  await step('Watch later queues a movie, a show and an episode, and drops what is finished', async () => {
    const open = async (section: string, title: string) => {
      await tab(section);
      await page.locator('.grid .card-main', { hasText: title }).click();
      await page.locator('.hero h1', { hasText: title }).waitFor();
    };
    const later = page.locator('.hero').getByRole('button', { name: 'Watch later', exact: true });
    const added = page.locator('.hero').getByRole('button', { name: 'Remove from Watch later' });
    await open('Movies', 'Glass Harbor');
    await later.click();
    await added.waitFor();
    await open('Shows', 'Hollow Pines');
    await later.click();
    await added.waitFor();
    await open('Shows', 'Signal North');
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Watch later: Thaw', exact: true }).click();
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Remove from Watch later' }).waitFor();
    await tab('My list');
    await page.getByRole('radio', { name: 'Watch later 3' }).click();
    await page.getByText('Next: S1 E1').waitFor();
    await shot('watch-later');
    const rows = page.locator('.episode strong');
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Move to the top' }).click();
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Move to the top' }).waitFor({ state: 'detached' });
    assert.deepEqual(await rows.allTextContents(), ['1Thaw', '2Glass Harbor', '3Hollow Pines']);
    await page.locator('.episode', { hasText: 'Thaw' }).getByRole('button', { name: 'Remove from Watch later' }).click();
    await page.getByRole('radio', { name: 'Watch later 2' }).waitFor();
    await button('Play all').click();
    await moving(page);
    await toTheEnd();
    // The movie is over, and the show is next.
    console.log(`      the end after ${await atTheEnd(app, page, 'Hollow Pines')} ms`);
    await shot('watch-later-next');
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Watch later 1' }).waitFor();
    assert.deepEqual(await rows.allTextContents(), ['1Hollow Pines']);
    await tab('Home');
    await page.getByRole('region', { name: 'Watch later' }).locator('.card').first().waitFor();
    await tab('My list');
    await page.getByRole('radio', { name: 'Watch later 1' }).click();
    await page.locator('.episode').getByRole('button', { name: 'Remove from Watch later' }).click();
    await page.getByText('Nothing to watch later yet').waitFor();
    await clearing(/titles? chosen/);
    await button('Clear them').click();
    await page.getByText('Titles you watch will show up here.').waitFor();
    assert.equal(mock.writes.length, before);
  });
  await step('recommended rows, themes and Not interested', async () => {
    await tab('Home');
    const picks = page.getByRole('region', { name: 'Top picks for you' });
    await picks.waitFor({ timeout: 40_000 });
    await page.getByRole('region', { name: /^Because you saved/ }).waitFor();
    await shot('home-picks');
    const card = picks.locator('.card').first();
    const title = (await card.locator('strong').textContent()) ?? '';
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await card.hover();
    await page.locator('.preview').getByRole('button', { name: 'Not interested' }).click();
    await page.mouse.move(5, 300);
    await page.locator('.toast', { hasText: 'will not be suggested' }).waitFor();
    await page.waitForFunction((t) => ![...document.querySelectorAll('.home .card strong')].some((e) => e.textContent === t), title);
    await page.locator('.toast', { hasText: 'will not be suggested' }).getByRole('button', { name: 'Undo' }).click();
    await page.locator('.home .card strong').getByText(title, { exact: true }).first().waitFor();
    await tab('Genres');
    await page.locator('.band', { hasText: 'Themes in your library' }).locator('.tile').first().click();
    await page.locator('.grid .card').first().waitFor();
    await shot('theme');
    assert.equal(mock.writes.length, before);
  });
  await step('genres are changed by hand, count everywhere, and are put back', async () => {
    const genres = page.getByRole('group', { name: 'Genres' });
    const genre = (name: string) => genres.getByRole('button', { name, exact: true });
    const ferry = page.locator('.grid .card-main', { hasText: 'Night Ferry' });
    const open = async () => {
      await tab('Movies');
      await ferry.click();
      await page.locator('.hero h1', { hasText: 'Night Ferry' }).waitFor();
    };
    await open();
    const first = (await genres.locator('.pill').first().textContent()) ?? '';
    await button('Change genres').click();
    await page.getByLabel('Genre to add').selectOption('Western');
    await button('Add genre').click();
    await genre('Western, added by you').waitFor();
    await button(`Take away ${first}`).click();
    await page.getByText(`You added Western and took away ${first}`).waitFor();
    await shot('genres-by-hand');
    // On the page of that genre, and in a search for it.
    await genre('Western, added by you').click();
    await ferry.waitFor();
    await page.getByText('1 added by you').waitFor();
    await shot('genre-by-hand-page');
    await page.getByLabel('Search', { exact: true }).fill('western movies');
    await button('Remove Western').waitFor();
    await page.locator('.card-main', { hasText: 'Night Ferry' }).first().waitFor();
    await page.getByLabel('Search', { exact: true }).fill('');
    // One step back, and then all of them.
    await open();
    await button('Change genres').click();
    await button(`Put ${first} back`).click();
    await genre(first).waitFor();
    await page.locator('.toast', { hasText: `${first} is back on Night Ferry` }).getByRole('button', { name: 'Undo' }).click();
    await genre(first).waitFor({ state: 'detached' });
    await button('Settings').click();
    await page.getByText('You added or took away genres on 1 title').waitFor();
    await button('Clear 1 genre change on this device').click();
    await page.locator('.toast', { hasText: 'Genre changes on this device cleared' }).getByRole('button', { name: 'Undo' }).click();
    await button('Clear 1 genre change on this device').waitFor();
    await open();
    await button('Undo all genre changes').click();
    await genre(first).waitFor();
    await genre('Western, added by you').waitFor({ state: 'detached' });
    assert.equal(mock.writes.length, before);
  });
  await step('the console makes a list on this device, and an agent of it', async () => {
    const task = await job('create a playlist called Evenings with drama movies under 2 hours');
    await state(task, 'Waiting for you');
    await task.getByLabel('Change this task').fill('add Night Ferry and call it Quiet evenings');
    await page.keyboard.press('Enter');
    await task.getByRole('heading', { name: 'Quiet evenings' }).waitFor();
    await state(task, 'Waiting for you');
    await shot('console-waiting');
    await task.getByRole('button', { name: 'Save changes' }).click();
    await state(task, 'Done');
    await task.getByRole('button', { name: 'Keep doing this' }).click();
    await button('Add agent').click();
    const agent = page.getByRole('region', { name: 'Agents' }).getByRole('article', { name: 'Quiet evenings' });
    await agent.getByRole('button', { name: 'Run now' }).click();
    await agent.getByText('Nothing needed changing').waitFor();
    const refused = await job('add Night Ferry to Lost at Sea');
    await refused.getByText('read-only mode is on').waitFor();
    await shot('console');
    await task.getByRole('button', { name: 'Open' }).click();
    await page.getByText('Kept on this device').waitFor();
    await page.locator('.episode').first().waitFor();
    await button('Change').click();
    await page.locator('.tries .pill', { hasText: 'Sort Quiet evenings by rating' }).waitFor();
    assert.equal(mock.writes.length, before);
  });
  await step('a prompt becomes chips, which can be narrowed and removed', async () => {
    const box = page.getByLabel('Search', { exact: true });
    const shown = () => page.locator('main .grid .card-text strong').allTextContents();
    const settled = () => page.locator('main[aria-busy="false"] .plan').waitFor();
    await box.focus();
    await page.locator('.prompt-panel', { hasText: 'Genres' }).waitFor();
    await shot('prompt-panel');
    await page.keyboard.type('movies under 2 hours');
    await settled();
    await button('Remove Movies').waitFor();
    await button('Remove Under 2 hours').waitFor();
    const wide = await shown();
    await shot('prompt-chips');
    await page.getByLabel('Narrow these down').fill('only unwatched drama');
    await page.keyboard.press('Enter');
    await button('Remove Drama').waitFor();
    await button('Remove Under 2 hours').waitFor();
    const fewer = await shown();
    assert(fewer.length > 0 && fewer.length < wide.length, `${wide.length} to ${fewer.length}`);
    await shot('prompt-narrowed');
    await button('Remove Drama').click();
    await button('Remove Drama').waitFor({ state: 'detached' });
    assert((await shown()).length > fewer.length);
  });
  await step('what a prompt leaves out is a chip, and comes back without it', async () => {
    const shown = () => page.locator('main .grid .card-text strong').allTextContents();
    await page.getByLabel('Search', { exact: true }).fill('dramas, no mysteries, not too sad');
    await button('Remove Drama').waitFor();
    await button('Remove Not Mystery').waitFor();
    await button('Remove Less sad').waitFor();
    const less = await shown();
    assert(less.includes('Fern Valley') && !less.includes('Winter Observatory') && !less.includes('Glass Harbor'), less.join(', '));
    await shot('prompt-left-out');
    await button('Remove Not Mystery').click();
    await page.locator('main .grid .card-text strong', { hasText: 'Winter Observatory' }).waitFor();
    await button('Remove Not Mystery').waitFor({ state: 'detached' });
    await button('Remove Less sad').waitFor();
    // This one is a mystery in no way, but sad.
    assert(!(await shown()).includes('Glass Harbor'));
    await button('Remove Less sad').click();
    await page.locator('main .grid .card-text strong', { hasText: 'Glass Harbor' }).waitFor();
  });
  await step('"play night ferry" starts on Enter, and the player takes commands', async () => {
    await page.getByLabel('Search', { exact: true }).fill('play night ferry');
    await page.locator('h1', { hasText: 'Play Night Ferry' }).waitFor();
    await page.waitForTimeout(2000);
    assert.equal(await page.locator('.player').count(), 0, 'it started while typing');
    await page.getByLabel('Search', { exact: true }).press('Enter');
    await moving(page);
    const tell = async (text: string, answer: string) => {
      await page.keyboard.press('/');
      await page.getByLabel('Tell the player what to do').fill(text);
      if (text.startsWith('forward')) await shot('player-prompt');
      await page.keyboard.press('Enter');
      await page.locator('.heard', { hasText: answer }).waitFor();
    };
    const from = await secondsShown();
    await tell('forward two minutes', '120 seconds forward');
    await moving(page);
    assert((await secondsShown()) >= from + 119);
    await tell('english subtitles', 'English');
    await moving(page);
    await page.locator('.cue').waitFor({ timeout: 15_000 });
    await tell('pause', 'Paused');
    assert(await page.evaluate(() => document.querySelector('video')?.paused));
    await tell('make me a sandwich', 'Try');
    await page.keyboard.press('/');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.player').count(), 1, 'Escape in the prompt closed the player');
    await page.keyboard.press('Escape');
    await page.locator('.player').waitFor({ state: 'detached' });
    assert.equal(mock.writes.length, before);
  });
  await step('arrow keys and the hover preview', async () => {
    await tab('Home');
    await page.locator('.shelf').nth(3).scrollIntoViewIfNeeded();
    // A scrolled page puts cards under the menu bar, where the wrong neighbour is nearest.
    const cards = page.getByRole('region', { name: 'Recently added movies' }).locator('.card-main');
    await cards.first().focus();
    await page.evaluate(() => document.activeElement?.scrollIntoView({ block: 'start' }));
    await page.keyboard.press('ArrowRight');
    const label = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    assert.equal(await label(), await cards.nth(1).getAttribute('aria-label'));
    await page.keyboard.press('ArrowLeft');
    assert.equal(await label(), await cards.first().getAttribute('aria-label'));
    await page.waitForTimeout(500);
    await page.locator('.shelf .card.poster').nth(1).hover();
    await page.locator('.preview').waitFor();
    await shot('preview');
  });
  await step('the search model and the speech model run', async () => {
    // Asked directly, because the app gets by without either, and a packaged one must have both.
    const view = async () => page.evaluate(() => (globalThis as unknown as { jellymind: { index(): Promise<{ ok: { state: string; builtIn: boolean; items: number; learned: number } }> } }).jellymind.index());
    for (let i = 0; (await view()).ok.state !== 'ready' && i < 60; i++) await page.waitForTimeout(1000);
    const { items, learned, ...now } = (await view()).ok;
    assert.deepEqual({ state: now.state, builtIn: now.builtIn, all: items > 0 && learned >= items }, { state: 'ready', builtIn: true, all: true });
    const said = spoken('play night ferry');
    // Without a voice to hand, a tone at least has to pass through the model.
    const sound = said ?? Buffer.from(Int16Array.from({ length: 32_000 }, (_, i) => 10_000 * Math.sin(i / 10)).buffer);
    const heard = await page.evaluate((base64) => (globalThis as unknown as { jellymind: { hear(pcm: Uint8Array): Promise<{ ok?: string; problem?: string }> } })
      .jellymind.hear(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))), sound.toString('base64'));
    const told = `${learned} titles learned; the speech model heard ${JSON.stringify(heard)} in ${said ? 'a spoken sentence' : 'a tone'}`;
    console.log(`      ${told}`);
    // The log of a run that went well cannot be read without signing in to GitHub.
    if (process.env['GITHUB_ACTIONS']) console.log(`::notice title=Models on ${process.platform}-${process.arch}::${told}`);
    assert.equal(heard.problem, undefined);
    if (said) assert.match(heard.ok ?? '', /night|ferry/i);
  });
  await step('without the index process, titles are found by their words and play, and Settings says what is wrong', async () => {
    const here = { app, page, problems };
    ({ app, page, problems } = await launch({}));
    try {
      const windows = await app.evaluate(({ utilityProcess }) => {
        const fork = utilityProcess.fork.bind(utilityProcess);
        utilityProcess.fork = (_, args, options) => fork('/there-is-no-such-file.js', args, options);
        // Where the app looks for the C++ runtime on Windows, which the machine of this test has.
        const root = process.env['SystemRoot'];
        if (process.platform === 'win32') process.env['SystemRoot'] = 'C:\\there-is-no-such-folder';
        return root;
      });
      await connectReadOnly();
      const remedy = "Microsoft's Visual C++ runtime, which is not on this computer. Install it from https://aka.ms/vc14/vc_redist.x64.exe";
      if (process.platform === 'win32') await page.locator('.toast', { hasText: remedy }).waitFor();
      await button('Settings').click();
      await page.getByText('The search index is not running. Search only matches words in titles and descriptions.').waitFor({ timeout: 30_000 });
      assert.equal(await page.locator('.warning', { hasText: remedy }).count(), process.platform === 'win32' ? 1 : 0);
      await shot('no-index');
      // ffmpeg gets it from the app, and cannot open a connection without the real one.
      if (windows) await app.evaluate((_, root) => { process.env['SystemRoot'] = root; }, windows);
      await page.getByLabel('Search', { exact: true }).fill('low tide');
      await page.locator('main .grid .card-main', { hasText: 'Low Tide' }).click();
      await page.locator('.hero').getByRole('button', { name: 'Play', exact: true }).click();
      await moving(page);
      await page.keyboard.press('Escape');
      all.push(...problems);
    } catch (e) {
      await explain(e);
      throw e;
    } finally {
      await app.close();
      ({ app, page, problems } = here);
    }
  });
  }
  if (part === 'endings' || part === 'all') {
  if (part === 'endings') await connectReadOnly();
  await step('the controls wait for a video that is slow to start', async () => {
    await tab('Movies');
    await page.locator('.grid .card-main', { hasText: 'Copper Wire' }).click();
    mock.hold = new Promise((r) => setTimeout(r, 5000));
    await page.locator('.hero').getByRole('button', { name: 'Play', exact: true }).click();
    const bar = await page.getByLabel('Position').boundingBox();
    assert(bar);
    const middle = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
    await mock.hold;
    mock.hold = undefined;
    await moving(page);
    // Without a move of the mouse, which would bring them back. A click there paused the video while they were hidden.
    assert.equal(await under(middle), 'input Position', 'the controls were gone when the picture came');
    await page.locator('.player.idle').waitFor({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await page.locator('.player').waitFor({ state: 'detached' });
  });
  await step('an episode plays to its end and offers the next', async () => {
    await tab('Shows');
    await page.locator('.grid .card-main').first().click();
    await page.locator('.episode').first().waitFor();
    await shot('series');
    await page.locator('.episode-main').first().click();
    await moving(page);
    await toTheEnd();
    console.log(`      the end after ${await atTheEnd(app, page)} ms`);
    await page.locator('.up-next', { hasText: /Starts in \d+ s/ }).waitFor();
    await shot('end');
    // Left alone, the next episode starts by itself.
    const from = Date.now();
    await page.locator('.end').waitFor({ state: 'detached', timeout: 15_000 });
    assert(Date.now() - from > 7000, 'it did not wait');
    await moving(page);
    await page.getByText(/S1 E2/).first().waitFor();
  });
  await step('after the last episode a similar show is offered, and Back leaves', async () => {
    await page.keyboard.press('Escape');
    await page.locator('.episode.done').first().waitFor();
    await page.locator('.episode-main').last().click();
    await moving(page);
    await toTheEnd();
    console.log(`      the end after ${await atTheEnd(app, page, 'No episodes left')} ms`);
    await page.locator('.up-next', { hasText: /S1 E1/ }).waitFor();
    await shot('end-show');
    await page.locator('.end').getByRole('button', { name: 'Back' }).click();
    await page.locator('.player').waitFor({ state: 'detached' });
    await page.waitForTimeout(11_000);
    assert.equal(await page.locator('.player').count(), 0, 'something started after leaving');
  });
  await step('after a movie a similar one starts by itself', async () => {
    await tab('Movies');
    await page.locator('.grid .card-main', { hasText: 'Low Tide' }).click();
    await page.locator('.hero').getByRole('button', { name: 'Play', exact: true }).click();
    await moving(page);
    await toTheEnd();
    console.log(`      the end after ${await atTheEnd(app, page, 'Like Low Tide')} ms`);
    const name = (await page.locator('.up-next h2').textContent()) ?? '';
    await shot('end-movie');
    await page.locator('.end').waitFor({ state: 'detached', timeout: 15_000 });
    await moving(page);
    assert.equal(await page.locator('.player-top strong').textContent(), name);
    await page.keyboard.press('Escape');
  });
  all.push(...problems);
  }
  if (part === 'channels' || part === 'all') {
  // Its own data folder, so nothing has been watched yet.
  if (part === 'all') {
    await app.close();
    ({ app, page, data, problems } = await launch({}));
  }
  const before = mock.writes.length;
  // The order is made from a number the app draws, so what is checked holds for every order.
  const entries = () => page.getByRole('region', { name: 'Up next' }).locator('.episode').evaluateAll((found) => found.map((e) => ({
    name: e.querySelector('strong')?.lastChild?.textContent ?? '', line: e.querySelector('.meta')?.textContent ?? '',
  })));
  const names = async () => (await entries()).map((e) => e.name);
  /** Every title on the channel whose page is shown. */
  const onIt = async () => {
    const chips = page.getByRole('region', { name: 'On this channel', exact: true }).locator('.on-it');
    await chips.first().waitFor();
    return (await chips.allTextContents()).map((s) => s.trim());
  };
  const tile = (section: string, name: string) => page.getByRole('region', { name: section }).locator('.tile', { hasText: name });
  const row = (name: string) => page.getByRole('row', { name, exact: true });
  /** A row's entries: what they are, and when. */
  const blocks = async (name: string) => {
    await row(name).locator('.block').first().waitFor();
    return row(name).locator('.block').evaluateAll((found) => found.map((b) => {
      const [title = '', more = ''] = [...b.querySelectorAll('strong, strong + .meta')].map((e) => e.textContent ?? '');
      const [start, end] = (/([\d:]+\s?[AP]?M?) – ([\d:]+\s?[AP]?M?)/.exec(b.getAttribute('aria-label') ?? '') ?? []).slice(1);
      const { left, right } = b.getBoundingClientRect();
      return { title: `${title} ${more}`, start, end, left, right };
    }));
  };
  const what = async (name: string) => (await blocks(name)).map((b) => b.title);
  const playing = async () => (await page.locator('.player-top > div').innerText()).replace(/\s*\n\s*/, ' ');
  const same = (block: string, shown: string) => assert.equal(shown.replace(/ \d{4}.*$/, ''), block.replace(/ \d{4}.*$/, ''));
  const leave = async () => {
    await page.keyboard.press('Escape');
    await page.locator('.player').waitFor({ state: 'detached' });
  };
  /** All of it, since it counts as usable while the last titles are still on their way. Before it is read it is "ready" too. */
  const learned = async () => {
    for (let i = 0; i < 200; i++) {
      const { ok } = await page.evaluate(() => (globalThis as unknown as { jellymind: { index(): Promise<{ ok?: { state: string; usable: boolean } }> } }).jellymind.index());
      if (ok?.usable && ok.state === 'ready') return;
      await page.waitForTimeout(200);
    }
    throw new Error('the library was not learned in time');
  };
  await step('a channel made from one show fills itself with titles like it', async () => {
    await connectReadOnly();
    await tab('Channels');
    await page.getByText('You have no channels yet').waitFor();
    await shot('channels-empty');
    await learned();
    await button('New channel from shows').click();
    assert(await button('Save channel').isDisabled());
    await page.getByLabel('Channel name').fill('Northern nights');
    await page.getByRole('switch', { name: 'Add titles like these', checked: true }).waitFor();
    await page.locator('.grid .card-main', { hasText: 'Signal North' }).click();
    await page.getByText('Starts from 1 title', { exact: true }).waitFor();
    await page.getByRole('radio', { name: 'All', exact: true }).click();
    await page.getByLabel('Find a title').fill('ferry');
    await page.locator('.grid .card-main', { hasText: 'Night Ferry' }).click();
    await page.getByText('Starts from 2 titles', { exact: true }).waitFor();
    await shot('channel-picker');
    await button('Save channel').click();
    await page.getByText('Starts from Night Ferry and Signal North, and fills itself with titles like them').waitFor();
    await page.locator('.episode').first().waitFor();
    const line = await entries();
    assert.equal(line.length, 6);
    // Only what stands out as like them, and not the whole library.
    const on = await onIt();
    assert(on.length >= 3 && on.length <= 8, on.join());
    for (const name of ['Signal North', 'Night Ferry', 'Low Tide']) assert(on.includes(name), on.join());
    const titles = line.map((e) => (/ · (Signal North|Hollow Pines) · /.exec(e.line)?.[1]) ?? e.name);
    assert.equal(new Set(titles).size, Math.min(6, on.length), titles.join());
    assert(titles.every((t) => on.includes(t)), titles.join());
    await page.getByText('The channel carries on after these').waitFor();
    assert(line.every((e) => / – /.test(e.line)), 'an entry has no times');
    await shot('channel');
  });
  await step('a channel can also play only what was chosen', async () => {
    await tab('Channels');
    await button('New channel from shows').click();
    await page.getByLabel('Channel name').fill('Just these');
    await page.getByRole('switch', { name: 'Add titles like these' }).click();
    await page.locator('.grid .card-main', { hasText: 'Signal North' }).click();
    await page.locator('.grid .card-main', { hasText: 'Hollow Pines' }).click();
    await page.getByRole('radio', { name: 'All', exact: true }).click();
    await page.getByLabel('Find a title').fill('ferry');
    await page.locator('.grid .card-main', { hasText: 'Night Ferry' }).click();
    await page.getByText('3 titles', { exact: true }).waitFor();
    await button('Save channel').click();
    await page.locator('.list-head h1', { hasText: 'Just these' }).waitFor();
    await page.locator('.episode').first().waitFor();
    const line = await names();
    for (let i = 0; i < 6; i += 3) assert(line.slice(i, i + 3).includes('Night Ferry'), line.join());
    assert.deepEqual(line.filter((n) => ['Icebound', 'Static', 'Thaw'].includes(n)), ['Icebound', 'Static']);
  });
  await step('a channel is made from rules, with a count that follows them', async () => {
    await tab('Channels');
    await button('New channel from rules').click();
    await page.getByLabel('Channel name').fill('Laughs and heists');
    const rules = page.getByRole('complementary', { name: 'Rules' });
    const on = (n: number) => page.getByText(`${n} titles on this channel now`).waitFor();
    await on(20);
    await rules.getByRole('radio', { name: 'Movies' }).click();
    await on(18);
    await rules.getByRole('checkbox', { name: 'Comedy' }).click();
    await on(4);
    await rules.getByRole('checkbox', { name: 'Crime' }).click();
    await on(5);
    await shot('channel-rules');
    await rules.getByRole('radio', { name: 'All of these' }).click();
    await page.getByText('1 title on this channel now').waitFor();
    await rules.getByRole('radio', { name: 'Any of these' }).click();
    // The way back from a title keeps what was filled in.
    await page.locator('.grid .card-main').first().click();
    await page.locator('.hero h1').waitFor();
    await button('Back').click();
    await on(5);
    assert.equal(await page.getByLabel('Channel name').inputValue(), 'Laughs and heists');
    await button('Save channel').click();
    await page.getByText('Movies · Comedy or Crime').waitFor();
    await page.locator('.episode').first().waitFor();
    assert.deepEqual((await names()).slice(0, 5).toSorted(), ['Copper Wire', 'Corner Bakery', 'Late Shift', 'Raincheck', 'Spare Keys']);
    await shot('channel-from-rules');
    const first = await names();
    // Another order may by chance be the same one.
    for (let i = 0; i < 5 && (await names()).join() === first.join(); i++) {
      await button('Shuffle again').click();
      await page.waitForTimeout(500);
    }
    assert.notDeepEqual(await names(), first);
  });
  await step('a channel leaves a genre out, and says so', async () => {
    const change = async (then: string) => {
      await button('Edit').click();
      const group = button(/^Leave out/);
      if (await group.getAttribute('aria-expanded') === 'false') await group.click();
      await page.getByRole('checkbox', { name: 'Not Romance' }).click();
      await page.getByText(then).waitFor();
    };
    await change('3 titles on this channel now');
    await shot('channel-leave-out');
    await button('Save channel').click();
    await page.getByText('Movies · Comedy or Crime · Not Romance').waitFor();
    assert.deepEqual([...new Set(await names())].toSorted(), ['Copper Wire', 'Late Shift', 'Spare Keys']);
    await change('5 titles on this channel now');
    await button('Save channel').click();
    await page.getByText('Movies · Comedy or Crime', { exact: true }).waitFor();
  });
  await step('filters on the Movies page become a channel', async () => {
    await tab('Movies');
    await page.getByRole('complementary', { name: 'Filters' }).getByRole('checkbox', { name: '2010s' }).click();
    await shot('filters-to-channel');
    await button('Make a channel from these filters').click();
    await page.getByRole('complementary', { name: 'Rules' }).getByRole('checkbox', { name: '2010s', checked: true }).waitFor();
    await button('Cancel').click();
    await button('Make a channel from these filters').waitFor();
  });
  const own = ['Just these', 'Laughs and heists', 'Northern nights'];
  await step('the guide has a row for each channel, with times that follow each other', async () => {
    await tab('Channels');
    await row(own[0] ?? '').locator('.block').first().waitFor();
    // Rows come in one after the other, and what comes in can still move the ones above. Measured once they stand still.
    const places = () => page.evaluate(() => [...document.querySelectorAll('.guide-line .block')].map((b) => Math.round(b.getBoundingClientRect().left)).join());
    for (let last = '', tries = 0; tries < 40; tries++) {
      const now = await places();
      if (now && now === last) break;
      last = now;
      await page.waitForTimeout(150);
    }
    const columns = await row(own[0] ?? '').locator('.block').evaluateAll((found) => found.map((b) => b.getBoundingClientRect().left));
    for (const name of own) {
      const line = await blocks(name);
      assert.equal(line.length, 4);
      await row(name).locator('.block').first().getByText('On now').waitFor();
      assert.equal(await row(name).getByText('On now').count(), 1);
      line.slice(1).forEach((b, i) => {
        assert.equal(b.start, line[i]?.end, `${name}: ${b.title}`);
        assert(Math.abs(b.left - (line[i]?.right ?? 0)) < 3, `${name}: a gap before ${b.title}`);
      });
      assert(line.every((b, i) => b.right - b.left >= 218 && Math.abs(b.left - (columns[i] ?? 0)) < 3), `${name} is out of line: ${line.map((b) => `${Math.round(b.left)}–${Math.round(b.right)}`).join(' ')} against ${columns.map(Math.round).join(' ')}`);
    }
  });
  await step('arrow keys move through the guide, and Enter plays', async () => {
    const focused = () => page.evaluate(() => ({ row: document.activeElement?.closest('[role=row]')?.getAttribute('aria-label'), at: [...(document.activeElement?.closest('.guide-line')?.querySelectorAll('.block') ?? [])].indexOf(document.activeElement as Element) }));
    await row('Just these').locator('.block').first().focus();
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await focused(), { row: 'Just these', at: 1 });
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await focused(), { row: 'Laughs and heists', at: 1 });
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual(await focused(), { row: 'Just these', at: 0 });
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Open Just these');
    await page.keyboard.press('ArrowRight');
    const [first = ''] = await what('Just these');
    await page.keyboard.press('Enter');
    await moving(page);
    same(first, await playing());
    await leave();
  });
  await step('watching a channel moves its row, and no other', async () => {
    const [mine, others] = [await what('Just these'), [await what('Laughs and heists'), await what('Northern nights')]];
    await row('Just these').locator('.block').nth(1).click();
    await moving(page);
    same(mine[1] ?? '', await playing());
    await toTheEnd();
    // The next on the channel, and not the next episode of this show.
    await atTheEnd(app, page);
    await shot('channel-next');
    await button('Play now').click();
    await moving(page);
    same(mine[2] ?? '', await playing());
    await clickBar(0.5);
    await moving(page);
    await leave();
    // Half-way through, it is on now and began earlier.
    await row('Just these').getByText(/ in · .* left$/).waitFor();
    assert.match((await row('Just these').locator('.block').first().getAttribute('aria-label')) ?? '', /^On now: .* left$/);
    const after = await what('Just these');
    assert.equal(after[0], mine[2]);
    // The first one was passed over, so its show has not moved on, but everything keeps its turn.
    const shows = (line: string[]) => line.slice(0, 3).map((t) => t.replace(/ S\d.*/, ''));
    assert.deepEqual(shows(after).slice(0, 2), shows(mine.slice(2)));
    assert.deepEqual([await what('Laughs and heists'), await what('Northern nights')], others);
    await shot('guide-watched');
    assert.equal(mock.writes.length, before);
  });
  await step('a channel goes on when what the guide showed of it is over', async () => {
    const line = await what('Laughs and heists');
    await row('Laughs and heists').locator('.block').last().click();
    await moving(page);
    same(line.at(-1) ?? '', await playing());
    await page.mouse.move(400, 300);
    await button('Next').click();
    await page.waitForFunction((was) => !document.querySelector('.player-top')?.textContent?.startsWith(was) && !!document.querySelector('.player-top'), (line.at(-1) ?? '').replace(/ \d{4}.*$/, ''));
    await moving(page);
    assert(['Copper Wire', 'Corner Bakery', 'Late Shift', 'Raincheck', 'Spare Keys'].includes((await playing()).trim()), await playing());
    await leave();
  });
  await step('a channel is found by what is on it, and one is made where none fits', async () => {
    const find = page.getByLabel('Find a channel');
    const rows = () => page.locator('.guide-row:not(.times)').evaluateAll((found) => found.map((r) => r.getAttribute('aria-label')));
    // Neither word is in the name, nor in a genre.
    await find.fill('a heist at a petrol station');
    await page.getByText(/channels? fits?, best first/).waitFor();
    assert.equal((await rows())[0], 'Laughs and heists');
    await row('Laughs and heists').getByText(/^Has .*Late Shift/).waitFor();
    await shot('guide-search');
    // Best on a channel by its name.
    await find.fill('northern nights');
    await page.waitForFunction(() => document.querySelector('.guide-row:not(.times)')?.getAttribute('aria-label') === 'Northern nights');
    await page.keyboard.press('Escape');
    await page.getByText('Times count from now').waitFor();
    assert.equal((await rows()).length >= 3, true);
    // A title by its name: only channels that have it.
    await find.fill('Low Tide');
    await row('Northern nights').getByText('Has Low Tide', { exact: true }).waitFor();
    assert.equal((await rows()).some((name) => name === 'Laughs and heists' || name === 'Just these'), false);
    const none = page.getByText('No channel fits “a botanist raising a child in the hills”');
    await find.fill('a botanist raising a child in the hills');
    await none.waitFor();
    await shot('guide-no-match');
    await button('Make a channel from this').click();
    assert.equal(await page.getByLabel('Channel name').inputValue(), 'A botanist raising a child in the hills');
    await button('Remove Fern Valley').waitFor();
    await page.getByRole('switch', { name: 'Add titles like these', checked: true }).waitFor();
    await shot('channel-from-search');
    await button('Cancel').click();
    // The way back keeps what was typed.
    await none.waitFor();
    await button('Clear').click();
    await row('Just these').waitFor();
  });
  await step('channels made from what is being watched appear, and can be kept and changed', async () => {
    // One show in progress, whatever the channels happened to play.
    await tab('Shows');
    await page.locator('.grid .card-main', { hasText: 'Signal North' }).click();
    const mark = (name: string) => page.locator('.hero').getByRole('button', { name, exact: true });
    await mark('Mark as watched').click();
    await mark('Mark as not watched').click();
    await mark('Mark as watched').waitFor();
    await page.locator('.episode', { hasText: 'Icebound' }).getByRole('button', { name: 'Mark as watched' }).click();
    await page.locator('.episode.done', { hasText: 'Icebound' }).waitFor();
    await tab('Channels');
    await row('Now watching').locator('.block').first().waitFor();
    await page.getByRole('radio', { name: 'Channels' }).click();
    // Nothing here is enough like it for a channel of its own.
    assert.equal(await tile('For you', 'More like Signal North').count(), 0);
    await tile('For you', 'Now watching').click();
    await page.locator('.episode').first().waitFor();
    assert.equal(await page.getByRole('button', { name: /^Not on this channel/ }).count(), 0);
    await button('Keep this channel').click();
    await button('Edit').click();
    await page.getByLabel('Channel name').fill('My evenings');
    for (const name of ['Night Ferry', 'Hollow Pines', 'Copper Wire', 'Corner Bakery', 'Late Shift', 'Raincheck', 'Spare Keys']) {
      const chosen = button(`Remove ${name}`);
      if (await chosen.count()) await chosen.click();
    }
    await page.getByRole('switch', { name: 'Only what I have not watched' }).click();
    await button('Save channel').click();
    await page.locator('.list-head h1', { hasText: 'My evenings' }).waitFor();
    assert.deepEqual(await names(), ['Static', 'Thaw']);
    await tab('Channels');
    await tile('For you', 'Now watching').waitFor();
    await tile('Your channels', 'My evenings').waitFor();
    await shot('channels');
  });
  await step('a channel is deleted, and Undo brings it back', async () => {
    await tile('Your channels', 'My evenings').click();
    await button('Delete').click();
    await tile('Your channels', 'Northern nights').waitFor();
    assert.equal(await tile('Your channels', 'My evenings').count(), 0);
    await page.locator('.toast', { hasText: 'My evenings deleted' }).getByRole('button', { name: 'Undo' }).click();
    await page.locator('.list-head h1', { hasText: 'My evenings' }).waitFor();
  });
  await step('a channel gets another name on its page', async () => {
    await button('Rename').click();
    const name = page.getByLabel('New name');
    await name.fill('  ');
    assert(await button('Save name').isDisabled());
    await name.fill('Dropped');
    await page.keyboard.press('Escape');
    await page.locator('.list-head h1', { hasText: 'My evenings' }).waitFor();
    await button('Rename').click();
    await name.fill('Late evenings');
    await shot('channel-rename');
    await page.keyboard.press('Enter');
    await page.locator('.list-head h1', { hasText: 'Late evenings' }).waitFor();
    await shot('channel-renamed');
    await button('Rename').click();
    await name.fill('My evenings');
    await button('Save name').click();
    await page.locator('.list-head h1', { hasText: 'My evenings' }).waitFor();
  });
  await tab('Channels');
  await page.getByRole('radio', { name: 'Guide' }).click();
  const kept = await what('Just these');
  all.push(...problems);
  await app.close();
  await step('channels are still there after reopening the app, where they were', async () => {
    ({ app, page, problems } = await launch({}, data));
    await page.locator('.home h1').waitFor();
    await tab('Channels');
    for (const name of [...own, 'My evenings']) await row(name).locator('.block').first().waitFor();
    assert.deepEqual(await what('Just these'), kept);
    assert.equal(mock.writes.length, before);
  });
  all.push(...problems);
  {
    const sitcoms = new MockJellyfin();
    sitcoms.titles.push(...structuredClone(SITCOMS));
    await sitcoms.start();
    const mine = [app, page, problems] as const;
    ({ app, page, problems } = await launch({}));
    /** Described in much the same words, and still never on a channel that starts from people in an office or a family. */
    const cartoons = ['Agent Mallard', 'Hey Marvin!'];
    const none = (on: string[]) => assert.deepEqual(on.filter((t) => cartoons.includes(t)), [], on.join());
    try {
      await step('a channel is made in the console without AI, and has nothing animated on it', async () => {
        await connectReadOnly(sitcoms.url);
        await page.locator('.home h1').waitFor();
        await learned();
        const task = await job('Make a channel called Office hours like The Branch and Five to a Bathroom');
        await state(task, 'Waiting for you');
        const plan = task.getByRole('region', { name: 'New channel Office hours' });
        await plan.getByText('Starts from The Branch and Five to a Bathroom, and fills itself with titles like them').waitFor();
        none(await plan.locator('.entries strong').allTextContents());
        await shot('console-channel');
        // Nothing is made before it is approved.
        assert.equal(await plan.getByRole('button', { name: 'Open the channel' }).count(), 0);
        await tab('Channels');
        await page.getByText('You have no channels yet').waitFor();
        await tab('Console');
        await task.getByRole('button', { name: 'Save changes' }).click();
        await state(task, 'Done');
        await plan.getByRole('button', { name: 'Open the channel' }).click();
        await page.locator('.list-head h1', { hasText: 'Office hours' }).waitFor();
        assert.deepEqual((await onIt()).toSorted(), ['Five to a Bathroom', 'Shared Driveway', 'The Branch', 'Town Hall']);
        await shot('channel-from-console');
        await tab('Channels');
        await row('Office hours').locator('.block').first().waitFor();
      });
      await step('a channel by genre is worked out in the console, and discarding it makes none', async () => {
        const task = await job('make a comedy movie channel');
        await state(task, 'Waiting for you');
        await task.getByRole('region', { name: /^New channel/ }).getByText('Movies · Comedy').waitFor();
        await task.getByRole('button', { name: 'Discard' }).click();
        await state(task, 'Discarded');
        await tab('Channels');
        await row('Office hours').locator('.block').first().waitFor();
        assert.equal(await page.locator('.guide-row:not(.times)').count(), 1);
      });
      await step('a channel is renamed and deleted from the chat, after agreeing, and Undo brings it back', async () => {
        const renaming = await job('rename the office hours channel to Desk jobs');
        await state(renaming, 'Waiting for you');
        await renaming.getByRole('region', { name: 'Channel Desk jobs' }).getByText('Renamed from “Office hours”').waitFor();
        await shot('chat-channel-rename');
        await tab('Channels');
        await row('Office hours').waitFor();
        await tab('Console');
        await renaming.getByRole('button', { name: 'Save changes' }).click();
        await renaming.getByText('“Office hours” is now called “Desk jobs”').waitFor();
        await tab('Channels');
        await row('Desk jobs').locator('.block').first().waitFor();
        assert.equal(await row('Office hours').count(), 0);
        // From the prompt at the top of every page as well.
        await page.getByLabel('Search', { exact: true }).fill('I don’t want the desk jobs channel any more');
        await page.keyboard.press('Enter');
        const deleting = page.getByRole('article', { name: 'I don’t want the desk jobs channel any more' });
        await state(deleting, 'Waiting for you');
        await deleting.getByRole('region', { name: 'Delete the channel Desk jobs' }).waitFor();
        await shot('chat-channel-delete');
        await deleting.getByRole('button', { name: 'Save changes' }).click();
        await deleting.getByText('“Desk jobs” was deleted').waitFor();
        await shot('chat-channel-deleted');
        await tab('Channels');
        await page.getByText('You have no channels yet').waitFor();
        await tab('Console');
        await deleting.getByRole('button', { name: 'Undo' }).click();
        await deleting.getByText('“Desk jobs” is back on your Channels page').waitFor();
        assert.equal(await deleting.getByRole('button', { name: 'Undo' }).count(), 0);
        await tab('Channels');
        await row('Desk jobs').locator('.block').first().waitFor();
        const missing = await job('delete the gardening channel');
        await missing.getByText('There is no channel called “gardening”. You have “Desk jobs”').waitFor();
        const back = await job('call the desk jobs channel Office hours');
        await state(back, 'Waiting for you');
        await back.getByRole('button', { name: 'Save changes' }).click();
        await state(back, 'Done');
        await tab('Channels');
        await row('Office hours').waitFor();
      });
      await step('a title is taken off a channel from the chat, after agreeing, and put back', async () => {
        const taking = await job('take Town Hall off the office hours channel');
        await state(taking, 'Waiting for you');
        const change = taking.getByRole('region', { name: 'Channel Office hours' });
        await change.getByText('Taken off').waitFor();
        await change.getByText('Town Hall').waitFor();
        await shot('chat-channel-take-off');
        await taking.getByRole('button', { name: 'Save changes' }).click();
        await taking.getByText('“Town Hall” will not be on “Office hours”').waitFor();
        await tab('Channels');
        await button('Open Office hours').click();
        assert.equal((await onIt()).includes('Town Hall'), false);
        const back = await job('put Town Hall back on the office hours channel');
        await state(back, 'Waiting for you');
        await back.getByRole('button', { name: 'Save changes' }).click();
        await back.getByText('“Town Hall” can be on “Office hours” again').waitFor();
        const wrong = await job('take Night Ferry off the office hours channel');
        await wrong.getByText('“Night Ferry” is not on “Office hours”').waitFor();
        await tab('Channels');
      });
      await step('what the guide shows is taken off a channel from there', async () => {
        const line = row('Office hours');
        await line.locator('.block').first().waitFor();
        const off = line.getByRole('button', { name: /^Take off this channel: / }).nth(1);
        const show = /^Take off this channel: ([^·,(]+)/.exec((await off.getAttribute('aria-label')) ?? '')?.[1]?.trim() ?? '';
        assert(show);
        await line.locator('.guide-cell').nth(1).hover();
        await shot('guide-take-off');
        await off.click();
        const told = page.locator('.toast', { hasText: `${show} will not be on Office hours` });
        await told.waitFor();
        await page.waitForFunction((s) => ![...document.querySelectorAll('[role=row][aria-label="Office hours"] .block')].some((b) => b.textContent?.includes(s)), show);
        await told.getByRole('button', { name: 'Undo' }).click();
        await button('Open Office hours').click();
        await page.getByRole('region', { name: 'On this channel', exact: true }).getByRole('button', { name: show, exact: true }).waitFor();
        await tab('Channels');
      });
      await step('a title is taken off a channel, and put back in the editor', async () => {
        const gone = async (name: string) => page.getByRole('region', { name: 'On this channel', exact: true }).getByRole('button', { name, exact: true }).waitFor({ state: 'detached' });
        await button('Open Office hours').click();
        await onIt();
        await button('Not on this channel: Town Hall').click();
        await gone('Town Hall');
        assert.equal((await entries()).some((e) => e.line.includes('Town Hall')), false);
        await shot('channel-taken-off');
        await page.locator('.toast', { hasText: 'Town Hall will not be on Office hours' }).getByRole('button', { name: 'Undo' }).click();
        await button('Not on this channel: Town Hall').click();
        await gone('Town Hall');
        await button('Edit').click();
        await page.getByRole('radio', { name: 'Normal', checked: true }).waitFor();
        await page.getByRole('radio', { name: 'Wide' }).click();
        await shot('channel-how-close');
        const off = page.getByRole('region', { name: 'Not on this channel' });
        await off.getByRole('button', { name: 'Put Town Hall back' }).click();
        await off.waitFor({ state: 'detached' });
        await button('Save channel').click();
        await page.locator('.list-head h1', { hasText: 'Office hours' }).waitFor();
        const on = await onIt();
        assert(on.includes('Town Hall') && on.includes('Staff Party') && on.length > 4, on.join());
        none(on);
      });
      await step('a channel made from what is being watched keeps to the same boundaries', async () => {
        await tab('Shows');
        await page.locator('.grid .card-main', { hasText: 'Five to a Bathroom' }).click();
        await page.locator('.episode', { hasText: 'Hot Water' }).getByRole('button', { name: 'Mark as watched' }).click();
        await page.locator('.episode.done').waitFor();
        await tab('Channels');
        await page.getByRole('radio', { name: 'Channels' }).click();
        await tile('For you', 'More like Five to a Bathroom').click();
        const on = await onIt();
        assert(on.length >= 3, on.join());
        none(on);
        await shot('channel-automatic');
        assert.equal(sitcoms.writes.length, 0);
      });
      all.push(...problems);
    } finally {
      await app.close();
      await sitcoms.stop();
      [app, page, problems] = mine;
    }
  }
  await step('the guide fits, with titles of a usual length', async () => {
    // Without a file to play, the mock's titles keep the lengths they have.
    const plain = await new MockJellyfin().start();
    const other = await launch({});
    const mine = [app, page, problems] as const;
    ({ app, page, problems } = other);
    try {
      await connectReadOnly(plain.url);
      await page.locator('.home h1').waitFor();
      await learned();
      const save = (channel: object) => page.evaluate((c) => (globalThis as unknown as { jellymind: { saveChannel(c: object): Promise<{ ok?: string }> } }).jellymind.saveChannel(c), channel);
      const find = (name: string) => plain.titles.find((t) => t.Name === name)?.Id;
      for (const [title, rest] of Object.entries({
        'Northern nights': { items: [find('Signal North')], alike: true }, 'Out at sea': { items: [find('Low Tide'), find('Hollow Pines')], alike: true },
        'Laughs and heists': { rules: { genres: ['Comedy', 'Crime'], anyGenre: true } }, 'Shows all day': { rules: { type: 'Series' } },
      })) assert((await save({ title, seed: 5, ...rest })).ok);
      await tab('Shows');
      await page.locator('.grid .card-main', { hasText: 'Signal North' }).click();
      await page.locator('.episode', { hasText: 'Icebound' }).getByRole('button', { name: 'Mark as watched' }).click();
      await page.locator('.episode.done').waitFor();
      await tab('Channels');
      for (const name of ['Now watching', 'Northern nights', 'Out at sea', 'Laughs and heists', 'Shows all day']) await row(name).locator('.block').first().waitFor();
      for (const [width, cards] of [[1360, 4], [900, 3], [1800, 5]] as const) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]?.setSize(w, 860), width);
        await page.waitForFunction((w) => Math.abs(innerWidth - w) < 40, width);
        await page.waitForTimeout(300);
        await shot(`guide-${width}`);
        assert.equal(await row('Northern nights').locator('.block').count(), cards, `at ${width}`);
        // Every card is wide enough, and nothing in it is cut off or lies over something else.
        const wrong = await page.locator('.block').evaluateAll((found) => found.flatMap((b) => [
          ...(b.getBoundingClientRect().width < 218 ? ['narrow'] : []),
          ...[b, ...b.querySelectorAll('.when, strong, .meta')].flatMap((e) => (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 ? [`cut off: ${e.textContent}`] : [])),
        ]));
        assert.deepEqual(wrong, [], `at ${width}`);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways');
      }
      all.push(...problems);
    } finally {
      await app.close();
      await plain.stop();
      [app, page, problems] = mine;
    }
  });
  }
  if (part === 'updates' || part === 'all') {
  await step('titles added, edited and deleted on a server that does not tell are noticed', async () => {
    await app.close();
    ({ app, page, data, problems } = await launch({ JELLYMIND_CHECK_SECONDS: '2' }));
    await connectReadOnly();
    await tab('Movies');
    const movie = (name: string) => page.locator('.grid .card-main').getByText(name, { exact: true });
    await movie('Low Tide').waitFor();
    // Let the first look pass, so that what follows is found by comparing.
    await page.waitForTimeout(5000);
    const kept = structuredClone(mock.titles);
    const ferry = mock.titles.find((t) => t.Name === 'Night Ferry');
    assert(ferry);
    mock.titles.push({ ...ferry, Id: 'f'.repeat(32), Name: 'Brand New' });
    mock.titles.splice(mock.titles.findIndex((t) => t.Name === 'Low Tide'), 1);
    ferry.Name = 'Day Ferry';
    await movie('Brand New').waitFor();
    await movie('Day Ferry').waitFor();
    await movie('Low Tide').waitFor({ state: 'detached' });
    assert.equal(await movie('Night Ferry').count(), 0);
    await shot('updates');
    // The index follows as well.
    await page.getByLabel('Search', { exact: true }).fill('brand new');
    await page.locator('.grid .card-main').getByText('Brand New', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    const asked = () => mock.requests.filter((r) => r.query['fields']?.includes('Overview')).length;
    await page.waitForTimeout(3000);
    const before = asked();
    await page.waitForTimeout(5000);
    assert.equal(asked(), before, 'the library was read again though nothing changed');
    mock.titles.splice(0, Infinity, ...kept);
    await movie('Low Tide').waitFor();
  });
  all.push(...problems);
  }
  if (part === 'remote' || part === 'all') {
    if (part === 'remote') await connectReadOnly();
    const movie = async (name: string) => {
      await tab('Movies');
      await page.locator('.grid .card-main', { hasText: name }).first().click();
      await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    };
    const rated = (stars: number) => page.locator('.rating button.on').nth(stars - 1).and(page.getByLabel('Take your rating away')).waitFor();
    /** Another device: an app of its own, with this server from the start. */
    const onAnother = async (user: string, f: () => Promise<void>) => {
      const here = { app, page, problems };
      ({ app, page, problems } = await launch({ JELLYMIND_SERVER_URL: `http://127.0.0.1:${SERVER_PORT}` }));
      try {
        await page.getByLabel('Server address').fill(mock.url);
        await page.getByRole('switch').click();
        await page.getByLabel('Username').fill(user);
        await page.getByLabel('Password').fill(user);
        await button('Sign in').click();
        await page.locator('.nav-tabs').waitFor();
        await f();
        all.push(...problems);
      } catch (e) {
        await explain(e);
        throw e;
      } finally {
        await app.close();
        ({ app, page, problems } = here);
      }
    };
    await step('a rating is kept on this device, and taken away again', async () => {
      await movie('Low Tide');
      await button('2 stars').click();
      await rated(2);
      await movie('Cold Pier');
      await button('3 stars').click();
      await rated(3);
      await button(/Take your rating away$/).click();
      await page.getByText('Rate it', { exact: true }).waitFor();
      await tab('Channels');
      await button('New channel from shows').click();
      await page.getByLabel('Channel name').waitFor();
      assert.equal(await page.getByRole('switch', { name: 'For everyone' }).count(), 0, 'there is nobody to share with');
      await button('Cancel').click();
    });
    // The server as it is really started, reading the same Jellyfin.
    const server = spawn(process.execPath, [join(import.meta.dirname, '../../server/src/main.ts')], {
      env: {
        PATH: process.env['PATH'], JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: 'mock-api-key', JELLYMIND_JELLYFIN_USERNAME: 'demo',
        JELLYMIND_SERVER_PORT: String(SERVER_PORT), JELLYMIND_INDEX_FILE: join(data, 'server.duckdb'),
      },
    });
    const stopped = new Promise<number | null>((done) => server.once('exit', done));
    let said = '';
    for (const out of [server.stdout, server.stderr]) out.on('data', (d: Buffer) => (said += d.toString()));
    try {
      await step('moves to a JellyMind server and finds things there', async () => {
        for (let i = 0; i < 100 && !said.includes('listening'); i++) await page.waitForTimeout(100);
        assert(said.includes(`listening on http://127.0.0.1:${SERVER_PORT}`), said);
        await button('Settings').click();
        await button('Use a JellyMind server').click();
        await page.getByLabel('JellyMind server address').fill(mock.url);
        await button('Use this server').click();
        await page.getByRole('alert').filter({ hasText: 'That is the Jellyfin server' }).waitFor();
        await page.getByLabel('JellyMind server address').fill('http://127.0.0.1:1');
        await button('Use this server').click();
        await page.getByRole('alert').filter({ hasText: 'could not be reached' }).waitFor();
        await page.getByLabel('JellyMind server address').fill(`http://127.0.0.1:${SERVER_PORT}/`);
        await shot('server-form');
        await button('Use this server').click();
        await page.getByText(`The index is on the JellyMind server at 127.0.0.1:${SERVER_PORT}`).waitFor();
        await page.getByText(/can be found by name or by what they are about/).waitFor({ timeout: 40_000 });
        await shot('server-in-use');
        await page.getByLabel('Search', { exact: true }).fill('an empty ship drifting with nobody on board');
        await page.locator('main[aria-busy="false"] h1', { hasText: 'an empty ship' }).waitFor();
        assert((await page.locator('.grid .card-text strong').allTextContents()).slice(0, 3).includes('Low Tide'));
        await tab('Home');
        await page.getByRole('region', { name: 'Top picks for you' }).waitFor({ timeout: 15_000 });
      });
      let made = '';
      await step('what this device kept is taken over, and ratings, the queue and channels are kept there', async () => {
        await movie('Low Tide');
        await rated(2);
        await movie('Night Ferry');
        await button('4 stars').click();
        await rated(4);
        await shot('rating');
        await button('Change genres').click();
        await page.getByLabel('Genre to add').selectOption('Western');
        await button('Add genre').click();
        await button('Western, added by you').waitFor();
        await page.locator('.hero').getByRole('button', { name: 'Watch later', exact: true }).click();
        await page.locator('.hero').getByRole('button', { name: 'Remove from Watch later', exact: true }).waitFor();
        await tab('Channels');
        await button('New channel from shows').click();
        await page.getByLabel('Channel name').fill('Evening for all');
        await page.getByRole('radio', { name: 'Movies' }).click();
        for (const name of ['Night Ferry', 'Kite Season']) await page.locator('.grid .card-main', { hasText: name }).click();
        await page.getByRole('switch', { name: 'Add titles like these' }).click();
        await page.getByText('For everyone', { exact: true }).click();
        await shot('for-everyone');
        await button('Save channel').click();
        await page.getByRole('heading', { level: 1, name: 'Evening for all' }).waitFor();
        await page.getByText('For everyone on your JellyMind server').waitFor();
        await button('Edit').waitFor();
        await shot('shared-channel-own');
        made = 'Evening for all';
      });
      await step('the same viewer sees them on another device, and what is changed there comes back', async () => {
        await onAnother('demo', async () => {
          await movie('Night Ferry');
          await rated(4);
          await button('Western, added by you').waitFor();
          await page.locator('.hero').getByRole('button', { name: 'Remove from Watch later', exact: true }).waitFor();
          await movie('Low Tide');
          await rated(2);
          await tab('Channels');
          await page.getByRole('row', { name: made }).getByText('Shared').waitFor();
          await shot('shared-guide');
          await button(`Open ${made}`).click();
          await button('Edit').click();
          assert(await page.getByRole('switch', { name: 'For everyone' }).isChecked());
          await page.getByLabel('Channel name').fill('Evening together');
          await button('Save channel').click();
          await page.getByRole('heading', { level: 1, name: 'Evening together' }).waitFor();
          made = 'Evening together';
          await movie('Night Ferry');
          await button('5 stars').click();
          await rated(5);
          await button('Undo all genre changes').click();
          await button('Western, added by you').waitFor({ state: 'detached' });
        });
        await tab('Channels');
        // As when somebody comes back to the app.
        await app.evaluate(({ app: main }) => main.emit('browser-window-focus'));
        await button(`Open ${made}`).waitFor();
        await movie('Night Ferry');
        await rated(5);
        await button('Western, added by you').waitFor({ state: 'detached' });
        // For the next viewer, who should not see it.
        await movie('Kite Season');
        await button('Change genres').click();
        await page.getByLabel('Genre to add').selectOption('Western');
        await button('Add genre').click();
        await button('Western, added by you').waitFor();
      });
      await step('a channel on the server is renamed and deleted from the chat, for other devices too', async () => {
        const save = async (task: Awaited<ReturnType<typeof job>>) => {
          await state(task, 'Waiting for you');
          await task.getByRole('button', { name: 'Save changes' }).click();
          await state(task, 'Done');
        };
        const renaming = await job(`rename the ${made} channel to Night in`);
        await renaming.getByText('for everyone on your JellyMind server').waitFor();
        await shot('chat-shared-channel-rename');
        await save(renaming);
        await tab('Channels');
        await button('Open Night in').waitFor();
        made = 'Night in';
        const [first, shown] = [app, page.getByRole('button', { name: 'Open Night in', exact: true })];
        // As when somebody comes back to the app.
        const look = () => first.evaluate(({ app: main }) => main.emit('browser-window-focus'));
        await onAnother('demo', async () => {
          await tab('Channels');
          await button('Open Night in').waitFor();
          const deleting = await job('delete the night in channel');
          await save(deleting);
          await look();
          await shown.waitFor({ state: 'detached' });
          await deleting.getByRole('button', { name: 'Undo' }).click();
          await deleting.getByText('“Night in” is back on your Channels page').waitFor();
          await look();
          await shown.waitFor();
        });
      });
      await step('another viewer sees the channel, without what they may not see or change', async () => {
        await onAnother('child', async () => {
          await tab('Channels');
          await page.getByRole('row', { name: made }).getByText('Shared').waitFor();
          await button(`Open ${made}`).click();
          await page.getByRole('region', { name: 'On this channel' }).getByRole('button', { name: 'Kite Season', exact: true }).waitFor();
          assert.equal(await page.getByText('Night Ferry').count(), 0, 'a hidden title showed');
          await button('Play').waitFor();
          for (const name of ['Edit', 'Shuffle again', 'Rename', 'Delete']) assert.equal(await button(name).count(), 0, `${name} was offered`);
          assert.equal(await page.getByRole('button', { name: /^Not on this channel/ }).count(), 0);
          await shot('shared-channel-other');
          const answer = await page.evaluate((title) => {
            type Raw = { channels(): Promise<{ ok: { channel: { title: string } }[] }>; saveChannel(c: unknown): Promise<{ problem?: string }> };
            const raw = (globalThis as unknown as { jellymind: Raw }).jellymind;
            return raw.channels().then(({ ok }) => raw.saveChannel({ ...ok.find((c) => c.channel.title === title)?.channel, title: 'Taken' }));
          }, made);
          assert.match(answer.problem ?? '', /Only whoever made this channel/);
          const refused = await job(`delete the ${made} channel`);
          await refused.getByText('Only whoever made it, or an administrator, can change it').waitFor();
          await movie('Kite Season');
          await page.getByText('Rate it', { exact: true }).waitFor();
          assert.equal(await button('Western, added by you').count(), 0);
          await tab('My list');
          await page.getByRole('radio', { name: 'Watch later 0' }).waitFor();
        });
      });
      await step('a new device needs only the address of the JellyMind server', async () => {
        const here = { app, page, problems };
        ({ app, page, problems } = await launch({}));
        try {
          await button('Use a JellyMind server').click();
          const address = page.getByLabel('JellyMind server address');
          await address.fill(mock.url);
          await button('Continue').click();
          await page.getByRole('alert').filter({ hasText: 'That is not a JellyMind server' }).waitFor();
          await address.fill('http://127.0.0.1:1');
          await button('Continue').click();
          await page.getByRole('alert').filter({ hasText: 'could not be reached' }).waitFor();
          await address.fill(`127.0.0.1:${SERVER_PORT}`);
          await shot('one-address');
          await button('Continue').click();
          const found = page.getByRole('group', { name: 'Jellyfin server' });
          await found.getByText('Mock', { exact: true }).waitFor();
          await found.getByText(mock.url, { exact: true }).waitFor();
          assert.equal(await page.getByLabel('Server address').count(), 0);
          await page.getByRole('switch').click();
          await page.getByLabel('Username').fill('demo');
          await page.getByLabel('Password').fill('wrong');
          await button('Sign in').click();
          await page.getByRole('alert').filter({ hasText: 'did not accept' }).waitFor();
          await found.waitFor();
          await shot('one-address-found');
          await page.getByLabel('Password').fill('demo');
          await button('Sign in').click();
          await movie('Night Ferry');
          await rated(5);
          await button('Settings').click();
          await page.getByText(`The index is on the JellyMind server at 127.0.0.1:${SERVER_PORT}`).waitFor();
          all.push(...problems);
        } catch (e) {
          await explain(e);
          throw e;
        } finally {
          await app.close();
          ({ app, page, problems } = here);
        }
      });
      await step('says so when that server stops, and moves back to this computer', async () => {
        server.kill('SIGTERM');
        assert.equal(await stopped, 0, said);
        // What was fetched last still shows, and a change that could not be kept does not.
        await movie('Night Ferry');
        await rated(5);
        await button('1 star').click();
        await page.locator('.toast', { hasText: 'The JellyMind server could not be reached, so that was not saved' }).waitFor();
        await shot('not-saved');
        await rated(5);
        await tab('Channels');
        await button(`Open ${made}`).waitFor();
        // By name, from what the app already has.
        await page.getByLabel('Search', { exact: true }).fill('night ferry');
        await page.locator('.grid .card-text strong', { hasText: 'Night Ferry' }).waitFor();
        await button('Settings').click();
        await button('Use this computer instead').click();
        await button('Use a JellyMind server').waitFor();
        await page.getByText(/can be found by name or by what they are about/).waitFor({ timeout: 40_000 });
        // The files of this device are as they were.
        await movie('Night Ferry');
        await page.getByText('Rate it', { exact: true }).waitFor();
        await movie('Low Tide');
        await rated(2);
        await tab('Channels');
        await page.getByRole('heading', { level: 1, name: 'Channels' }).waitFor();
        assert.equal(await button(`Open ${made}`).count(), 0);
        await button('Settings').click();
      });
      await step('an AI server is chosen in Settings, and its key stays out of sight', async () => {
        const asked: { route: string; key: string; genres: boolean; probe: boolean }[] = [];
        const ai = createServer((req, res) => void (async () => {
          let body = '';
          for await (const chunk of req) body += String(chunk);
          // It answers one question only: which genres a title belongs to.
          const genres = body.includes('"name":"genres"');
          asked.push({ route: req.url ?? '', key: req.headers.authorization ?? '', genres, probe: body.includes('Count from') });
          const ok = req.headers.authorization === 'Bearer mock-ai-key';
          const fits = body.includes('Signal North (') ? [{ genre: 'Western', score: 8 }] : [];
          res.writeHead(!ok ? 401 : genres || req.url === '/v1/models' ? 200 : 500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(!ok ? {} : genres ? { choices: [{ message: { content: JSON.stringify({ fits }) } }] } : { data: [{ id: 'talker' }, { id: 'listener' }] }));
        })()).listen(0, '127.0.0.1');
        await new Promise((done) => ai.once('listening', done));
        const address = `http://127.0.0.1:${(ai.address() as AddressInfo).port}`;
        await button('Use an AI server').click();
        await page.getByLabel('AI server address').fill(address);
        await page.getByLabel('AI server key').fill('wrong');
        await button('Choose models').click();
        await page.getByRole('alert').filter({ hasText: 'did not accept that key' }).waitFor();
        await page.getByLabel('AI server key').fill('mock-ai-key');
        await button('Choose models').click();
        await page.getByLabel('Understanding longer requests').selectOption('talker');
        await shot('ai-server');
        await button('Use these').click();
        await page.locator('.facts dd', { hasText: 'talker' }).waitFor();
        // It does not answer when it is measured, so the safe limit stays.
        await page.getByText('Takes 2 requests at a time.').waitFor({ timeout: 20_000 });
        await shot('ai-queue');
        const known = await page.evaluate(() => (globalThis as unknown as { jellymind: { aiServer(): Promise<unknown> } }).jellymind.aiServer());
        assert.deepEqual(known, { ok: { url: address, hasKey: true, fromEnvironment: false, llm: 'talker' } });
        assert(!readFileSync(join(data, 'ai-server')).includes('mock-ai-key'), 'the key was saved in the clear');
        await page.getByText(/can be found by name or by what they are about/).waitFor({ timeout: 40_000 });
        // The model puts a second title beside the one its tags put there.
        await tab('Genres');
        await page.locator('.tile', { hasText: 'Western' }).getByText('2 titles').waitFor({ timeout: 40_000 });
        await page.locator('.tile', { hasText: 'Western' }).click();
        await page.locator('.grid .card-main').getByText('Signal North', { exact: true }).first().waitFor();
        await shot('matched-genre');
        await button('Settings').click();
        // The saved key goes to its own address only.
        const elsewhere: string[] = [];
        const other = createServer((req, res) => {
          elsewhere.push(req.headers.authorization ?? '');
          res.writeHead(401).end();
        }).listen(0, '127.0.0.1');
        await new Promise((done) => other.once('listening', done));
        await button('Change').click();
        await page.getByLabel('AI server address').fill(`http://127.0.0.1:${(other.address() as AddressInfo).port}`);
        await button('Choose models').click();
        await page.getByRole('alert').filter({ hasText: 'did not accept that key' }).waitFor();
        assert.deepEqual(elsewhere, ['']);
        await button('Cancel').click();
        const plans = () => asked.filter((a) => a.route === '/v1/chat/completions' && !a.genres && !a.probe && a.key === 'Bearer mock-ai-key').length;
        const before = plans();
        await page.getByLabel('Search', { exact: true }).fill('people who slowly stop trusting each other somewhere cold');
        await page.keyboard.press('Enter');
        for (let i = 0; i < 100 && plans() === before; i++) await page.waitForTimeout(100);
        assert(plans() > before, 'the chosen model was not asked');
        await button('Settings').click();
        await button('Stop using it').click();
        await button('Use an AI server').waitFor();
        ai.close();
        other.close();
      });
      assert(!said.includes('mock-api-key'), 'the server printed its key');
    } finally {
      server.kill();
    }
    all.push(...problems);
  }
  if (process.platform === 'darwin' && (part === 'voice' || part === 'all')) {
    // A made-up voice stands in for the microphone.
    const speak = async (text: string) => {
      const file = join(data, `${text.replaceAll(' ', '-')}.wav`);
      execFileSync('say', ['-v', 'Samantha', '-o', file, '--file-format=WAVE', '--data-format=LEI16@48000', `[[slnc 1000]] ${text} [[slnc 4000]]`]);
      await app.close();
      ({ app, page, problems } = await launch({}, data, ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}%noloop`,
        // Its sound process may not read files otherwise.
        '--disable-features=AudioServiceSandbox,AudioServiceOutOfProcess']));
      const address = page.getByLabel('Server address');
      await page.locator('.home h1').or(address).first().waitFor();
      if (await address.isVisible()) await connectReadOnly();
      await page.locator('.home h1').waitFor();
      await button('Speak').waitFor({ timeout: 40_000 });
    };
    await step('a spoken request starts a movie', async () => {
      await speak('play night ferry');
      await button('Speak').click();
      await button('Stop listening').waitFor();
      await shot('listening');
      await page.locator('.player-top strong', { hasText: 'Night Ferry' }).waitFor({ timeout: 20_000 });
      await moving(page);
    });
    await step('a spoken description finds something', async () => {
      await speak('unwatched drama under two hours');
      await page.keyboard.press('v');
      await button('Remove Unwatched').waitFor({ timeout: 20_000 });
      await button('Remove Drama').waitFor();
      await button('Remove Under 2 hours').waitFor();
    });
    await step('the player takes spoken commands', async () => {
      await speak('go forward two minutes');
      await tab('Movies');
      await page.locator('.grid .card-main', { hasText: 'Low Tide' }).click();
      await page.locator('.hero').getByRole('button', { name: /^(Play|Resume)$/ }).click();
      await moving(page);
      const from = await secondsShown();
      await page.keyboard.press('v');
      await page.locator('.heard', { hasText: 'Listening' }).waitFor();
      assert(await page.evaluate(() => document.querySelector('video')?.muted), 'the film kept talking');
      await page.locator('.heard', { hasText: '120 seconds forward' }).waitFor({ timeout: 20_000 });
      await moving(page);
      assert((await secondsShown()) >= from + 119);
      assert(!(await page.evaluate(() => document.querySelector('video')?.muted)));
      await page.keyboard.press('v');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.player').count(), 1, 'Escape closed the player and not only the microphone');
    });
    all.push(...problems);
  }
  if (part === 'screen-reader' || part === 'all') {
    // What a screen reader is given on each screen, and where the focus is after each step. How it sounds only a person can say.
    if (part === 'all') await app.close();
    if (part === 'all') ({ app, page, data, problems } = await launch({}, undefined, MICROPHONE));
    /** Nothing on this screen may be without a name, or out of reach of the keyboard. */
    const clean = async (screen: string) => {
      // What is about to change the page, such as an answer on its way, has come by then.
      await page.waitForTimeout(300);
      assert.deepEqual(await faults(page), [], screen);
    };
    /** What has the focus, by name. */
    const focused = () => page.evaluate(() => {
      const e = document.activeElement;
      return !e || e === document.body ? 'nothing' : (e.getAttribute('aria-label') ?? e.textContent ?? '');
    });
    const focusOn = async (what: RegExp) => {
      const until = Date.now() + 4000;
      while (!what.test(await focused()) && Date.now() < until) await page.waitForTimeout(100);
      assert.match(await focused(), what);
    };
    const announced = (words: string) => page.waitForFunction((w) => document.querySelector('#said')?.textContent?.includes(w), words);
    const press = (key: string) => page.keyboard.press(key);
    const radio = (name: RegExp) => page.getByRole('radio', { name });
    const start = async () => {
      await page.locator('.hero').getByRole('button', { name: /^(Play|Resume)$/ }).press('Enter');
      await moving(page);
    };

    await step('signing in: names, a problem and a code', async () => {
      await clean('sign-in');
      await button('Use a JellyMind server').click();
      await clean('sign-in with a JellyMind server');
      await button('Sign in with the address of Jellyfin instead').click();
      await page.getByLabel('Server address').fill(mock.url);
      await page.getByLabel('Username').fill('nobody');
      await button('Sign in').press('Enter');
      await page.getByRole('alert').waitFor();
      await focusOn(/^Sign in$/);
      await button('Use Quick Connect').press('Enter');
      const code = (await page.locator('.quick strong').textContent()) ?? '';
      assert((await tree(page)).some((n) => n.name === [...code].join(' ')), 'the code is not read digit by digit');
      await clean('Quick Connect');
      await connectReadOnly();
      await page.locator('.home h1').waitFor();
      await focusOn(/^Home$/);
      await clean('Home');
    });
    await step('a page that opens says its name, and the way back returns to where one was', async () => {
      await tab('Movies');
      await announced('Movies');
      assert.equal(await page.title(), 'Movies - JellyMind');
      await page.getByRole('checkbox', { name: '2010s' }).press('Enter');
      await page.getByRole('button', { name: 'Year, 1 chosen' }).waitFor();
      await clean('Movies');
      const card = page.locator('.grid .card-main', { hasText: 'Night Ferry' });
      assert.match((await card.getAttribute('aria-label')) ?? '', /^Night Ferry, 2019, /);
      await card.press('Enter');
      await focusOn(/^Night Ferry$/);
      await clean('a movie');
      await button('Back').press('Enter');
      await focusOn(/^Night Ferry, 2019/);
    });
    await step('saving, rating and Undo are said, and the focus stays', async () => {
      await press('Enter');
      await page.locator('.hero').getByRole('button', { name: 'Add to list' }).press('Enter');
      await announced('Night Ferry added to your list');
      await focusOn(/^Remove from list$/);
      await clean('a notification');
      await page.locator('.toast button').press('Enter');
      await page.locator('.hero').getByRole('button', { name: 'Add to list' }).waitFor();
      await focusOn(/^Add to list$/);
      await button('4 stars').press('Enter');
      await announced('Rated 4 of 5 stars');
      await focusOn(/^4 stars, your rating/);
    });
    await step('the genres of a title: who added one, and every change is said', async () => {
      await button('Change genres').press('Enter');
      assert.equal(await button('Change genres').getAttribute('aria-expanded'), 'true');
      await clean('changing genres');
      await page.getByLabel('Genre to add').selectOption('Western');
      await button('Add genre').press('Enter');
      await announced('Western added to Night Ferry');
      await button('Western, added by you').waitFor();
      await focusOn(/^Genre to add$/);
      await clean('a genre that was added');
      await button('Take away Western').press('Enter');
      await announced('Western taken away from Night Ferry');
      await button('Take away Western').waitFor({ state: 'detached' });
      await page.waitForTimeout(300);
      assert.notEqual(await focused(), 'nothing');
      await button('Put Western back').press('Enter');
      await announced('Western is back on Night Ferry');
      await button('Put Western back').waitFor({ state: 'detached' });
      await page.waitForTimeout(300);
      assert.notEqual(await focused(), 'nothing');
    });
    await step('a show: each episode, and each of its buttons, says which it is', async () => {
      await tab('Shows');
      await page.locator('.grid .card-main', { hasText: 'Signal North' }).press('Enter');
      await page.locator('.episode').first().waitFor();
      await page.locator('.episode', { hasText: 'Icebound' }).getByRole('button', { name: /^Mark as watched/ }).press('Enter');
      await announced('Icebound marked as watched');
      await page.getByRole('button', { name: /^Play Icebound, .*, watched$/ }).waitFor();
      await clean('a show');
      assert.deepEqual(await alike(page, '.episodes'), []);
    });
    await step('the ideas under the prompt can be reached with the keyboard, and answers are said', async () => {
      await press('/');
      await page.locator('.prompt-panel').waitFor();
      await clean('ideas');
      await press('ArrowDown');
      assert(await page.evaluate(() => !!document.activeElement?.closest('.prompt-panel')), await focused());
      await press('Escape');
      await page.locator('.prompt-panel').waitFor({ state: 'detached' });
      assert.equal(await page.locator('h1').textContent(), 'Signal North', 'Escape left the page and not only the ideas');
      await focusOn(/^Search$/);
      await page.getByLabel('Search', { exact: true }).fill('movies under 2 hours');
      await button('Remove Movies').waitFor();
      await announced('Results for “movies under 2 hours”');
      await clean('results');
      await button('Remove Movies').press('Enter');
      await button('Remove Movies').waitFor({ state: 'detached' });
      await focusOn(/^Remove Under 2 hours$/);
      await page.getByLabel('Search', { exact: true }).fill('');
    });
    await step('genres, picked together', async () => {
      await tab('Genres');
      await page.locator('.pick').nth(0).press('Enter');
      await page.locator('.pick').nth(1).press('Enter');
      await announced(' + ');
      assert.equal(await page.locator('.tile[aria-pressed=true]').count(), 2);
      await clean('genres');
      await button('Show titles').press('Enter');
      await focusOn(/ \+ /);
      await clean('a genre');
    });
    await step('the player: its slider, its lists and its messages without a mouse', async () => {
      await tab('Movies');
      await page.locator('.grid .card-main', { hasText: 'Night Ferry' }).press('Enter');
      await start();
      await focusOn(/^Player$/);
      await clean('the player');
      const slider = page.getByLabel('Position');
      // As a screen reader moves it: the value changes, and no pointer is involved.
      await slider.fill('200');
      await page.waitForTimeout(400);
      await moving(page);
      assert((await secondsShown()) >= 200, 'the film did not move');
      assert.match((await slider.getAttribute('aria-valuetext')) ?? '', /^3:\d\d of \d+:\d\d$/);
      assert.equal(await page.getByLabel('Volume').getAttribute('aria-valuetext'), '100 percent');
      await button('Back 10 seconds').focus();
      await press('m');
      await announced('Muted');
      await press('m');
      await page.waitForTimeout(3500);
      await press('Tab');
      assert.equal(await page.locator('.player.idle').count(), 0, 'the controls are out of sight while they have the focus');
      const tracks = button('Audio and subtitles');
      await tracks.press('Enter');
      await page.getByRole('dialog', { name: 'Audio and subtitles' }).waitFor();
      assert.equal(await tracks.getAttribute('aria-expanded'), 'true');
      await clean('audio and subtitles');
      for (let i = 0; i < 6; i++) await press('Tab');
      assert(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')), 'Tab left the dialog');
      await press('Escape');
      await focusOn(/^Audio and subtitles$/);
      await press('Escape');
      await page.locator('.player').waitFor({ state: 'detached' });
      await focusOn(/^(Play|Resume)$/);
    });
    await step('the menu of a card opens, closes and gives the focus back', async () => {
      await tab('Home');
      const more = page.getByRole('region', { name: 'Finish watching' }).getByRole('button', { name: 'More for Night Ferry' });
      await more.press('Enter');
      await focusOn(/^Start over$/);
      await clean('the menu of a card');
      await press('ArrowDown');
      await focusOn(/^Details$/);
      await press('Escape');
      await focusOn(/^More for Night Ferry$/);
      assert.equal(await page.locator('.home').count(), 1);
    });
    await step('the end of a film says what comes next', async () => {
      await tab('Movies');
      await button('Clear all').press('Enter');
      await page.locator('.grid .card-main', { hasText: 'Low Tide' }).press('Enter');
      await start();
      await page.getByLabel('Position').focus();
      await press('End');
      console.log(`      the end after ${await atTheEnd(app, page)} ms`);
      await announced('Finished. Up next: ');
      await focusOn(/^Play now$/);
      await button("Don't start").press('Enter');
      await focusOn(/^Play now$/);
      await clean('the end');
      await press('Escape');
      await page.locator('.player').waitFor({ state: 'detached' });
    });
    await step('My list, a playlist, and clearing the history', async () => {
      await tab('My list');
      for (const name of [/^Watch later/, /^In progress/, /^Playlists/, /^History/]) {
        await radio(name).press('Enter');
        await clean(`My list, ${name.source}`);
      }
      await button('Clear history').press('Enter');
      await button(/^Choose all/).press('Enter');
      await page.locator('.floating').getByRole('button', { name: 'Clear', exact: true }).press('Enter');
      const sure = page.getByRole('alertdialog', { name: /^Clear \d+ titles? from your history\?$/ });
      await sure.waitFor();
      await focusOn(/^Back$/);
      await clean('the question before clearing');
      await press('Escape');
      await sure.waitFor({ state: 'detached' });
      await focusOn(/^Clear$/);
      await button('Cancel').press('Enter');
      await radio(/^Playlists/).press('Enter');
      await page.locator('.tiles .tile').first().press('Enter');
      await page.locator('.episode').first().waitFor();
      await clean('a playlist');
      assert.deepEqual(await alike(page, '.episodes'), []);
    });
    await step('channels, the guide and the editor', async () => {
      await tab('Channels');
      await button('New channel from shows').press('Enter');
      await page.getByLabel('Channel name').fill('North');
      await page.locator('.grid .card-main', { hasText: 'Signal North' }).press('Enter');
      await page.locator('.grid .card-main[aria-pressed=true]', { hasText: 'Signal North' }).waitFor();
      await clean('the editor');
      await button('Save channel').press('Enter');
      await page.locator('.episode').first().waitFor();
      await focusOn(/^North$/);
      await clean('a channel');
      await button('Rename').press('Enter');
      await clean('a new name');
      await press('Escape');
      await focusOn(/^Rename$/);
      await tab('Channels');
      await page.locator('.block').first().waitFor();
      await clean('the guide');
      await page.getByRole('button', { name: /^Take off this channel: Signal North/ }).first().waitFor();
      await button('New channel from rules').press('Enter');
      await clean('the rules');
    });
    await step('Settings and its forms', async () => {
      await button('Settings').press('Enter');
      await announced('Settings');
      await clean('Settings');
      await button('Clear 1 genre change on this device').press('Enter');
      await announced('Genre changes on this device cleared');
      await page.getByText('“Change genres” on the page').waitFor();
      await page.waitForTimeout(300);
      assert.notEqual(await focused(), 'nothing');
      await button('Use a JellyMind server').press('Enter');
      await button('Use an AI server').press('Enter');
      await clean('the forms in Settings');
    });
    await step('a sound tells that the microphone is open, and another that it is closed, unless they are turned off', async () => {
      // They cannot be heard here, but when each began and ended can be written down.
      await page.evaluate(() => {
        const heard: string[] = ((window as unknown as { heard: string[] }).heard = []);
        const { start: begin } = OscillatorNode.prototype;
        OscillatorNode.prototype.start = function (when?: number) {
          heard.push('sound');
          this.addEventListener('ended', () => heard.push('silence'));
          begin.call(this, when);
        };
        const { createMediaStreamSource: listen } = AudioContext.prototype;
        AudioContext.prototype.createMediaStreamSource = function (stream: MediaStream) {
          heard.push('listens');
          return listen.call(this, stream);
        };
      });
      const heard = async (...what: string[]) => {
        await page.waitForFunction((n) => (window as unknown as { heard: string[] }).heard.length >= n, what.length);
        await page.waitForTimeout(500);
        assert.deepEqual(await page.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0)), what);
      };
      const listenOnce = async () => {
        await button('Speak').press('Enter');
        await page.waitForFunction(() => (window as unknown as { heard: string[] }).heard.includes('listens'));
        await press('Escape');
        await button('Speak').waitFor();
      };
      await button('Speak').waitFor({ timeout: 40_000 });
      await listenOnce();
      await heard('sound', 'silence', 'listens', 'sound', 'silence');
      const setting = page.getByRole('switch', { name: /^Microphone sounds/ });
      assert(await setting.isChecked(), 'the sounds are off to begin with');
      await setting.press('Space');
      await shot('settings-speaking');
      await listenOnce();
      await heard('listens');
      // It is kept, and can be turned on again.
      await tab('Home');
      await button('Settings').press('Enter');
      assert(!(await setting.isChecked()), 'the setting was forgotten');
      await setting.press('Space');
      await listenOnce();
      await heard('sound', 'silence', 'listens', 'sound', 'silence');
    });
    await step('a task that goes on behind another page is told of once', async () => {
      await tab('Home');
      await page.waitForTimeout(1000);
      await page.evaluate(() => {
        const told: string[] = ((window as unknown as { told: string[] }).told = []);
        const line = document.querySelector('#said');
        if (line) new MutationObserver(() => line.textContent && told.push(line.textContent)).observe(line, { childList: true, characterData: true, subtree: true });
      });
      const told = () => page.evaluate(() => (window as unknown as { told: string[] }).told.filter((t) => t.includes('Mornings')));
      const asked = 'create a playlist called Mornings with drama movies';
      type Bridge = { jellymind: { startTask(text: string): Promise<unknown>; approveTask(id: string): Promise<unknown>; desk(): Promise<{ ok: { tasks: { id: string; text: string }[] } }> } };
      await page.evaluate((text) => (window as unknown as Bridge).jellymind.startTask(text), asked);
      await announced(`Waiting for you: ${asked}`);
      // Two things at once are read as one, and nobody answers that fast.
      await page.waitForTimeout(600);
      await page.evaluate(async (text) => {
        const { jellymind } = window as unknown as Bridge;
        await jellymind.approveTask((await jellymind.desk()).ok.tasks.find((t) => t.text === text)?.id ?? '');
      }, asked);
      await announced(`Done: ${asked}. New playlist “Mornings” with `);
      assert.equal(await page.locator('.home').count(), 1);
      await tab('Console');
      await page.getByRole('article', { name: asked, exact: true }).first().waitFor();
      await page.waitForTimeout(1000);
      const lines = await told();
      assert.deepEqual(lines.map((t) => t.split(':')[0]), ['Waiting for you', 'Done'], lines.join(' | '));
    });
    await step('the console says which task is ready, and an agent has a name', async () => {
      const task = await job('create a playlist called Evenings with drama movies');
      await announced('Waiting for you: create a playlist called Evenings');
      await clean('a task that waits');
      await task.getByRole('button', { name: 'Save changes' }).press('Enter');
      await announced('Done: create a playlist called Evenings');
      await task.getByRole('button', { name: 'Open Evenings' }).waitFor();
      await focusOn(/^(?!nothing$)/);
      await task.getByRole('button', { name: 'Keep doing this' }).press('Enter');
      await clean('the form for an agent');
      await button('Add agent').press('Enter');
      await announced('Agent added');
      await clean('an agent');
      await button(/^Remove from history: create a playlist called Evenings/).press('Enter');
      await task.waitFor({ state: 'detached' });
      await focusOn(/^(?!nothing$)/);
      await clean('the console');
    });
    all.push(...problems);
  }
  assert.deepEqual(all, [], 'the window reported errors');
  console.log('ok    no errors in the window');
} finally {
  await app.close().catch(() => {});
  await mock.stop();
}
