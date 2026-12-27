import { existsSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

const root = join(import.meta.dirname, '..');

/** A packaged app to check instead, such as out/test/JellyMind.app. It gets no settings and no PATH, so it must stand on its own. */
const packaged = process.env['JELLYMIND_TEST_APP'];

/** Starts the built app with its own empty data folder, away from the user's settings and keychain. */
export async function launch(env: Record<string, string>, data = mkdtempSync(join(tmpdir(), 'jellymind-app-')), flags: string[] = []): Promise<{ app: ElectronApplication; page: Page; data: string; problems: string[] }> {
  if (!packaged && !existsSync(join(root, 'dist/main.js'))) throw new Error('Build the app first: node apps/desktop/build.ts');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith('JELLYMIND_') && k !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>;
  const app = await _electron.launch({
    executablePath: packaged ? join(packaged, 'Contents/MacOS/JellyMind') : (createRequire(import.meta.url)('electron') as string),
    args: [...(packaged ? [] : [root]), '--use-mock-keychain', ...flags],
    env: { ...(packaged ? { HOME: process.env['HOME'] ?? '', TMPDIR: tmpdir(), PATH: '/usr/bin:/bin' } : clean), ...env, JELLYMIND_DATA_DIR: data },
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
