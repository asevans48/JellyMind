import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { programIn } from '../shipping.ts';

const root = join(import.meta.dirname, '..');

/** A packaged app to check instead: the program that `package.ts --test` names, or a macOS app. It gets no settings and only the system's PATH, so it must stand on its own. */
const given = process.env['JELLYMIND_TEST_APP'];
const packaged = given && resolve(given.endsWith('.app') ? programIn(given, 'darwin') : given);
/** What programs need to start at all on each system. */
const system = (): Record<string, string> => {
  const keep = process.platform === 'win32'
    ? ['SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'NUMBER_OF_PROCESSORS']
    : ['HOME', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'];
  const kept = Object.fromEntries(keep.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k] as string]])));
  return process.platform === 'win32' ? { ...kept, PATH: join(kept['SystemRoot'] ?? 'C:\\Windows', 'System32') } : { ...kept, TMPDIR: tmpdir(), PATH: '/usr/bin:/bin' };
};

/** The tests stay off the screen unless this says otherwise. How is in unseen.cjs. */
const shown = () => process.env['JELLYMIND_TEST_SHOW'] === '1';

/**
 * Electron for the app that was built and not packaged. macOS gives a program its place in the Dock before any of its
 * code runs, so for the tests there is a copy that says it wants none. On an Apple disk a copy takes no space.
 */
function electron(): string {
  const require = createRequire(import.meta.url);
  const program = require('electron') as string;
  if (process.platform !== 'darwin' || shown()) return program;
  const bundle = resolve(program, '../../..');
  const folder = join(root, '../../out/unseen', readFileSync(join(dirname(bundle), 'version'), 'utf8').trim());
  const copy = join(folder, 'Electron.app');
  if (!existsSync(copy)) {
    mkdirSync(folder, { recursive: true });
    const making = mkdtempSync(join(folder, 'making-'));
    execFileSync('cp', ['-cR', bundle, making]);
    execFileSync('plutil', ['-insert', 'LSUIElement', '-bool', 'true', join(making, 'Electron.app/Contents/Info.plist')]);
    try {
      renameSync(join(making, 'Electron.app'), copy);
    } catch (e) {
      // Another test was faster.
      if (!existsSync(copy)) throw e;
    }
    rmSync(making, { recursive: true, force: true });
  }
  return join(copy, 'Contents/MacOS/Electron');
}

/** Starts the built app with its own empty data folder, away from the user's settings and keychain. */
export async function launch(env: Record<string, string>, data = mkdtempSync(join(tmpdir(), 'jellymind-app-')), flags: string[] = []): Promise<{ app: ElectronApplication; page: Page; data: string; problems: string[] }> {
  if (!packaged && !existsSync(join(root, 'dist/main.js'))) throw new Error('Build the app first: node apps/desktop/build.ts');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith('JELLYMIND_') && k !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>;
  const app = await _electron.launch({
    executablePath: packaged || electron(),
    // A packaged app takes nothing that runs before it, so `package.ts --test` puts the same file inside.
    args: [...(packaged ? [] : ['-r', join(import.meta.dirname, 'unseen.cjs'), root]), '--use-mock-keychain', ...flags],
    env: { ...(packaged ? system() : clean), ...env, JELLYMIND_DATA_DIR: data, ...(shown() ? {} : { JELLYMIND_TEST_UNSEEN: '1' }) },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/.test(m.text())) problems.push(m.text());
  });
  return { app, page, data, problems };
}

export const video = (page: Page) =>
  page.evaluate(() => {
    const v = document.querySelector('video');
    return v ? { time: v.currentTime, ready: v.readyState, width: v.videoWidth, paused: v.paused } : undefined;
  });

/** Waits until the picture is moving, and says how long that took. */
export async function moving(page: Page, limit = 30_000): Promise<number> {
  const start = Date.now();
  let first: number | undefined;
  while (Date.now() - start < limit) {
    const v = await video(page);
    if (v && v.ready >= 3 && v.width > 0 && !v.paused) {
      if (first !== undefined && v.time > first + 0.2) return Date.now() - start;
      first ??= v.time;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the video did not start');
}

/** What is in the player and what ffmpeg did for it. Nothing here waits for long, so it also works on an app that is stuck. */
async function player(app: ElectronApplication, page: Page) {
  const soon = <T>(p: Promise<T>) => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, 5000))]).catch(() => undefined);
  const window = await soon(page.evaluate(() => {
    const v = document.querySelector('video');
    const round = (n: number) => Math.round(n * 10) / 10;
    return {
      position: document.querySelector('.scrub span')?.textContent,
      controls: document.querySelector('.player.idle') ? 'hidden' : 'shown',
      alert: document.querySelector('.player [role=alert]')?.textContent,
      video: v && {
        run: v.src.replace(/^.*\?/, ''), time: round(v.currentTime), loaded: v.buffered.length ? round(v.buffered.end(v.buffered.length - 1)) : 0,
        ready: v.readyState, network: v.networkState, paused: v.paused, ended: v.ended, error: v.error && `${v.error.code} ${v.error.message}`,
      },
    };
  }));
  const conversions = await soon(app.evaluate(() => (globalThis as unknown as { jellymindConversions(): { from: number; bytes: number; ended?: string; said: string }[] }).jellymindConversions().slice(-3)));
  return { window, conversions };
}

/** The essentials of a failure in words, because the pictures of a run on GitHub cannot always be fetched. */
export async function essentials(app: ElectronApplication, page: Page): Promise<string> {
  const { window, conversions } = await player(app, page);
  const text = await Promise.race([page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')), new Promise<string>((r) => setTimeout(r, 5000, 'the window does not answer'))]).catch((e: Error) => e.message);
  return [
    `player: ${JSON.stringify(window) ?? 'the window does not answer'}`,
    ...(conversions ?? []).map((c) => `ffmpeg from ${c.from.toFixed(1)} s: ${c.bytes} bytes, ${c.ended ?? 'still running'}${c.said && `, said: ${c.said.trim()}`}`),
    `on the screen: ${text.slice(0, 500)}`,
  ].map((l) => `      ${l}`).join('\n');
}

/**
 * Waits for the screen after the end. A slow machine gets the time it needs as long as something still moves: the video,
 * what is loaded of it, or ffmpeg. It is given up when the player reports a fault, when nothing moves, or when it is so slow that nobody would watch it.
 */
export async function atTheEnd(app: ElectronApplication, page: Page, text?: string | RegExp, limits = { still: 25_000, all: 180_000 }): Promise<number> {
  const start = Date.now();
  const screen = page.locator('.up-next', text ? { hasText: text } : {});
  for (let last = '', moved = start; ; await new Promise((r) => setTimeout(r, 200))) {
    if (await screen.isVisible()) return Date.now() - start;
    const now = await player(app, page);
    if (now.window?.alert) throw new Error(`the player reported a fault before the end: ${now.window.alert}`);
    const seen = JSON.stringify([now.window?.video?.run, now.window?.video?.time, now.window?.video?.loaded, now.conversions?.at(-1)?.bytes, now.window?.video === null]);
    if (seen !== last) [last, moved] = [seen, Date.now()];
    if (Date.now() - moved > limits.still) throw new Error(`the end did not come, and nothing has moved for ${limits.still / 1000} s`);
    if (Date.now() - start > limits.all) throw new Error(`the end did not come in ${limits.all / 1000} s, though the video still moves: this machine is too slow`);
  }
}
