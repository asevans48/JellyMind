/**
 * Drives the built app against the configured server, reading only. Prints counts and times,
 * never titles: errors are reduced to the step they happened in.
 */
import type { Desk } from '@jellymind/agents/types';
import type { Library } from '@jellymind/app-logic';
import type { Details } from '../src/api.ts';
import { launch, moving } from './app.ts';

const settings = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('JELLYMIND_'))) as Record<string, string>;
const { app, page, problems } = await launch(settings);
let failed = 0;
const step = async (name: string, f: () => Promise<string | void>) => {
  try {
    console.log(`ok    ${name}`, (await f()) ?? '');
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name} (${(e as Error).name}${/^at \d/.test((e as Error).message) ? `, ${(e as Error).message}` : ''})`);
  }
};
const ask = <T>(name: string, ...args: unknown[]) =>
  page.evaluate(async ([n, a]) => ((await (globalThis as never as { jellymind: Record<string, (...x: unknown[]) => Promise<{ ok: unknown }>> }).jellymind[n]?.(...a))?.ok), [name, args] as const) as Promise<T>;
const seconds = async () => ((await page.locator('.scrub span').first().textContent()) ?? '').split(':').reduce((s, x) => s * 60 + Number(x), 0);
const seekTo = async (share: number) => {
  await page.mouse.move(400, 300);
  const bar = await page.getByLabel('Position').boundingBox();
  if (!bar) throw new Error('no bar');
  const length = Number(await page.getByLabel('Position').getAttribute('max'));
  await page.mouse.click(bar.x + 8 + (bar.width - 16) * share, bar.y + bar.height / 2);
  await page.waitForTimeout(150);
  const ms = await moving(page);
  const at = await seconds();
  if (Math.abs(at - length * share) > length * 0.01 + 8) throw new Error(`at ${at} of ${length}`);
  return `${Math.round(share * 100)}% in ${ms} ms`;
};
const find = async (title: string) => {
  await page.keyboard.press('Escape');
  await page.getByLabel('Search', { exact: true }).fill(title);
  await page.locator('.grid .card-main').getByText(title, { exact: true }).first().click();
};

try {
  let library!: Library;
  let readOnly = false;
  const start = Date.now();
  await step('library opens', async () => {
    await page.locator('.hero h1').waitFor({ timeout: 40_000 });
    const ms = Date.now() - start;
    readOnly = (await ask<{ readOnly?: boolean }>('status')).readOnly === true;
    library = await ask<Library>('library');
    const n = (type: string) => library.titles.filter((t) => t.type === type).length;
    return `in ${ms} ms: ${n('Movie')} movies, ${n('Series')} shows, ${library.finish.length} to finish, ${library.next.length} in progress, ${library.lists.filter((l) => l.kind === 'collection').length} collections, ${library.lists.filter((l) => l.kind === 'playlist').length} playlists (readable: ${library.playlistsAvailable})`;
  });
  // Playing would report progress to the server, so nothing further happens without this.
  if (!readOnly) throw new Error('The app is not in read-only mode, or did not open. Stopping.');
  await step('artwork loads', async () => {
    await page.waitForTimeout(1500);
    const [good, all] = await page.evaluate(() => {
      const seen = [...document.images].filter((i) => i.complete);
      return [seen.filter((i) => i.naturalWidth > 0).length, seen.length] as const;
    });
    if (!good) throw new Error('none');
    return `${good} of ${all}`;
  });
  await step('the index fills', async () => {
    const from = Date.now();
    type View = { state: string; items: number; learned: number; usable: boolean; builtIn: boolean };
    let view = await ask<View>('index');
    // Movies and shows are learned first. The episodes can finish while the rest is checked.
    while (view.state === 'starting' || view.state === 'reading' || !view.usable) {
      if (view.state === 'failed' || Date.now() - from > 90_000) throw new Error('at 0');
      await page.waitForTimeout(500);
      view = await ask<View>('index');
    }
    return `${view.items} titles read, movies and shows learned after ${Math.round((Date.now() - from) / 1000)} s, ${view.builtIn ? 'on this machine' : 'on the AI server'}`;
  });
  await step('search by description, and similar titles', async () => {
    const times: number[] = [];
    let last = 0;
    for (const words of ['a crew stranded far from home', 'an unlikely friendship', 'someone wrongly accused tries to clear their name']) {
      const t = Date.now();
      const found = await ask<{ titles: unknown[]; meaning: boolean }>('ask', words);
      times.push(Date.now() - t);
      if (!found.meaning || !found.titles.length) throw new Error('at 0');
      last = found.titles.length;
    }
    const alike = await ask<unknown[]>('similar', library.titles[0]?.id);
    return `${last} titles in ${times.join(', ')} ms while still learning, ${alike.length} similar`;
  });
  await step('prompts with conditions', async () => {
    type Found = { titles: { card: { type: string; played: boolean; runtime?: number } }[]; sure: boolean };
    const words = 'unwatched movies under 2 hours';
    const from = Date.now();
    const { titles } = await ask<Found>('ask', words);
    const ms = Date.now() - from;
    if (!titles.length || titles.some(({ card: c }) => c.type !== 'Movie' || c.played || (c.runtime ?? 0) > 7200)) throw new Error('at 0');
    const vague = 'something gentle for a rainy evening';
    const first = await ask<Found>('ask', vague);
    const asked = Date.now();
    const better = first.sure ? undefined : await ask<Found | undefined>('think', vague);
    return `${titles.length} titles in ${ms} ms. ${first.sure ? 'No language model' : `The language model took ${Date.now() - asked} ms and ${better ? 'changed' : 'kept'} the results`}`;
  });
  const movies = library.titles.filter((t) => t.type === 'Movie' && !t.position);
  let film: Details | undefined;
  for (const m of movies.slice(0, 30)) {
    const d = await ask<Details>('details', m.id);
    if (/MPEG-2/.test(d.quality) && d.subtitles.some((s) => /dvd|vobsub/i.test(s))) {
      film = d;
      break;
    }
  }
  await step('the console makes a list on this device', async () => {
    const id = await ask<string>('startTask', 'create a playlist called Check with 5 unwatched comedy movies under 2 hours');
    const wait = async (state: string) => {
      for (let i = 0; i < 100; i++) {
        const task = (await ask<Desk>('desk')).tasks.find((t) => t.id === id);
        if (task?.state === state) return task;
        if (task?.state === 'failed') break;
        await page.waitForTimeout(200);
      }
      throw new Error(`not ${state}`);
    };
    const [change] = (await wait('waiting')).changes;
    if (!change?.local) throw new Error('it was meant for the server');
    await ask('approveTask', id);
    await wait('done');
    const lists = (await ask<Library>('library')).lists.filter((l) => l.local);
    if (lists.length !== 1) throw new Error('not kept');
    return `${lists[0]?.items.length} titles`;
  });
  await step('recommended rows', async () => {
    type Parts = { picks: { because?: string }[]; because: unknown[]; themes: { items: string[] }[] };
    const from = Date.now();
    const home = await ask<Parts | undefined>('home');
    if (!home?.picks.length || !home.themes.length) throw new Error('at 0');
    const ms = Date.now() - from;
    await page.getByRole('region', { name: 'Top picks for you' }).waitFor();
    return `${home.picks.length} picks (${home.picks.filter((p) => p.because).length} with a reason), ${home.because.length} "because" rows, ${home.themes.length} themes in ${ms} ms, ${await page.locator('.home .shelf').count()} rows on the page`;
  });
  await step('a DVD-rip movie plays', async () => {
    if (!film) throw new Error('none found');
    await find(film.card.title);
    await page.locator('.hero').getByRole('button', { name: 'Play', exact: true }).click();
    return `first picture ${await moving(page)} ms`;
  });
  await step('seeking in it', async () => [await seekTo(0.5), await seekTo(0.9), await seekTo(0.2)].join(', '));
  await step('its picture subtitles', async () => {
    await page.mouse.move(420, 320);
    await page.getByRole('button', { name: 'Audio and subtitles' }).click();
    await page.getByRole('radiogroup', { name: 'Subtitles' }).getByRole('radio').nth(1).click();
    await page.waitForTimeout(150);
    return `back in ${await moving(page)} ms`;
  });
  await step('and it ends', async () => {
    const length = Number(await page.getByLabel('Position').getAttribute('max'));
    const bar = await page.getByLabel('Position').boundingBox();
    if (!bar) throw new Error('no bar');
    await page.mouse.move(400, 300);
    await page.mouse.click(bar.x + 8 + (bar.width - 16) * (1 - 5 / length), bar.y + bar.height / 2);
    await page.locator('.end').waitFor({ timeout: 40_000 });
    await page.locator('.up-next', { hasText: /Starts in/ }).waitFor();
    await page.locator('.end').getByRole('button', { name: 'Back', exact: true }).click();
  });

  let direct: { series: string; season: number; index: number } | undefined;
  for (const s of library.titles.filter((t) => t.type === 'Series').slice(0, 60)) {
    const first = (await ask<Details>('details', s.id)).episodes[0];
    if (!first) continue;
    const d = await ask<Details>('details', first.id);
    if (/H\.264/.test(d.quality) && /MP4/.test(d.quality) && /aac/i.test(d.audio[0] ?? '')) {
      direct = { series: s.title, season: first.season ?? 0, index: 0 };
      break;
    }
  }
  await step('an episode plays', async () => {
    const series = direct?.series ?? library.titles.find((t) => t.type === 'Series')?.title;
    if (!series) throw new Error('none');
    await find(series);
    await page.locator('.episode-main').first().click();
    const ms = await moving(page);
    const src = await page.evaluate(() => document.querySelector('video')?.src ?? '');
    return `first picture ${ms} ms, ${src.includes('/src/') ? 'file as it is' : 'converted'}`;
  });
  await step('seeking in it', async () => [await seekTo(0.5), await seekTo(0.8)].join(', '));
  await page.keyboard.press('Escape');
  await step('collections and playlists open', async () => {
    let shown = 0;
    for (const l of library.lists.slice(0, 5)) shown += (await ask<unknown[]>('listItems', l.id)).length;
    return `${shown} titles in ${Math.min(5, library.lists.length)} lists`;
  });
  await step('episodes are learned too', async () => {
    const view = await ask<{ state: string; items: number; learned: number }>('index');
    return `${view.learned} of ${view.items} so far, ${view.state}`;
  });
  await step('channels line up', async () => {
    let from = Date.now();
    const all = await ask<{ automatic?: boolean }[]>('channels');
    const listed = Date.now() - from;
    // Kept in this run's own folder, and taken away again.
    const id = await ask<string>('saveChannel', { title: 'Check', order: 'shuffle', seed: 1, rules: { type: 'Series' } });
    from = Date.now();
    const made = await ask<{ count: number; lineup: { seriesId?: string }[] }>('channel', id);
    const ms = Date.now() - from;
    await ask('removeChannel', id);
    if (!made.lineup.length) throw new Error('empty');
    return `${all.filter((c) => c.automatic).length} made for you in ${listed} ms. Every show: ${made.count} titles, ${made.lineup.length} lined up from ${new Set(made.lineup.map((c) => c.seriesId)).size} shows in ${ms} ms`;
  });
  await step('only reads were sent', async () => {
    const log = await app.evaluate(() => (globalThis as never as { jellymindRequests(): { method: string }[] }).jellymindRequests().map((r) => r.method));
    if (!log.length || log.some((m) => m !== 'GET')) throw new Error('not only GET');
    return `${log.length} requests, all GET`;
  });
  console.log(problems.length ? `FAIL  ${problems.length} errors in the window` : 'ok    no errors in the window');
} finally {
  await app.close();
}
process.exitCode = failed || problems.length ? 1 : 0;
