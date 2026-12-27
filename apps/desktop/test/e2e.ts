/**
 * Drives the built app against the mock server.
 *   node test/e2e.ts [signed-in|read-only|all] [screenshot folder]
 * The two halves share nothing, so they can run at the same time.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MockJellyfin } from '@jellymind/jellyfin-mock';
import { launch, moving } from './app.ts';
import { dvdRip } from './sample.ts';

const [, , part = 'all', shots] = process.argv;
assert(['signed-in', 'read-only', 'all'].includes(part));
if (shots) mkdirSync(shots, { recursive: true });
const mock = await new MockJellyfin({ media: dvdRip() }).start();
let { app, page, data, problems } = await launch({});
const all = [...problems];
const step = async (name: string, f: () => Promise<unknown>) => {
  try {
    await f();
    console.log(`ok    ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}`);
    if (shots) await page.screenshot({ path: join(shots, 'failure.png') });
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
const writes = (route: string) => mock.writes.filter((r) => r.route === route);

try {
  if (part !== 'read-only') {
  await step('a wrong password is explained', async () => {
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await shot('connect');
    await page.getByRole('switch').click();
    await page.getByLabel('Password').fill('wrong');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'did not accept' }).waitFor();
  });
  await step('Quick Connect signs in', async () => {
    await button('Use Quick Connect').click();
    const code = (await page.locator('.quick strong').textContent()) ?? '';
    mock.approveQuickConnect(code);
    await page.locator('.hero h1').waitFor();
  });
  await step('disconnecting, then a password sign-in', async () => {
    await button('Settings').click();
    await button('Disconnect').click();
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await page.getByRole('switch').click();
    await page.getByLabel('Password').fill('demo');
    await button('Sign in').click();
    await page.locator('.hero h1').waitFor();
    await shot('home');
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
    await page.locator('.why', { hasText: 'With Mara Voss' }).first().waitFor();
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
    const bar = await page.getByLabel('Position').boundingBox();
    assert(bar);
    await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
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
  await step('an episode plays to its end and offers the next', async () => {
    await tab('Shows');
    await page.locator('.grid .card-main').first().click();
    await page.locator('.episode').first().waitFor();
    await shot('series');
    await page.locator('.episode-main').first().click();
    await moving(page);
    const bar = await page.getByLabel('Position').boundingBox();
    assert(bar);
    await page.mouse.click(bar.x + bar.width * 0.992, bar.y + bar.height / 2);
    await page.locator('.up-next').waitFor({ timeout: 25_000 });
    await shot('end');
    await button('Cancel').click();
    await button('Close').click();
    await page.locator('.episode.done').first().waitFor();
  });
  await step('collections and playlists open', async () => {
    await tab('Genres');
    await page.locator('.band .tile').first().click();
    await page.locator('.list-head h1').waitFor();
    await page.locator('.grid .card').first().waitFor();
    await shot('collection');
    await tab('My list');
    await page.getByRole('radio', { name: /Playlists/ }).click();
    await page.getByText('Playlists can only be read when').waitFor();
  });
  all.push(...problems);
  await app.close();
  await step('reopening remembers the sign-in', async () => {
    ({ app, page, problems } = await launch({}, data));
    await page.locator('.hero h1').waitFor();
    await button('Settings').click();
    await button('Disconnect').click();
  });
  }
  if (part !== 'signed-in') {
  const before = mock.writes.length;
  await step('read-only: playlists open, saving stays on this device', async () => {
    await page.getByLabel('Server address').fill(mock.url);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('API key').fill('mock-api-key');
    await button('Connect').click();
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
  all.push(...problems);
  }
  assert.deepEqual(all, [], 'the window reported errors');
  console.log('ok    no errors in the window');
} finally {
  await app.close().catch(() => {});
  await mock.stop();
}
