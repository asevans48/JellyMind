/** What the app talks to in a test: a mock Jellyfin with a viewer who has seen a few things, and a real JellyMind server. All on this machine. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { largeLibrary, MOCK_API_KEY, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { settingsFor } from '../../server/test/load/loopback.ts';
import { freePort, ServerProcess } from '../../server/test/load/process.ts';

const TICKS = 10_000_000;
export interface Stand {
  mock: MockJellyfin;
  /** Port of the JellyMind server on this machine. */
  port: number;
  stop(): Promise<void>;
}

/** `titles` asks for an invented library of that size instead of the usual small one. */
export async function openStand({ titles }: { titles?: number | undefined } = {}): Promise<Stand> {
  const mock = await new MockJellyfin({ png: true, ...(titles ? { library: largeLibrary({ titles, seed: 1 }) } : {}) }).start();
  const folder = mkdtempSync(join(tmpdir(), 'jellymind tv '));
  let server: ServerProcess | undefined;
  const stop = async () => {
    await server?.end();
    await mock.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    await haveSeenSome(mock);
    const port = await freePort();
    // Nothing answers at the address of the AI server, as in a home without one.
    const { settings, secrets } = settingsFor({ jellyfin: mock.url, ai: 'http://127.0.0.1:1', port, apiKey: MOCK_API_KEY, username: MOCK_USER.username, copyEveryHours: 0 });
    writeFileSync(join(folder, 'settings.env'), settings);
    writeFileSync(join(folder, 'secrets.env'), secrets, { mode: 0o600 });
    const now = (server = new ServerProcess(folder, undefined));
    await now.until('the server answers', () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false), 120);
    return { mock, port, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** Two films seen, one half way, one show at its second episode and another in the middle of its first. */
async function haveSeenSome(mock: MockJellyfin): Promise<void> {
  const post = async (path: string, body?: unknown) => {
    const r = await fetch(`${mock.url}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `MediaBrowser Token="${MOCK_API_KEY}"` }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw new Error(`The mock answered ${r.status} to ${path}`);
  };
  const films = mock.titles.filter((t) => t.Type === 'Movie');
  const shows = mock.titles.filter((t) => t.Type === 'Series');
  const first = (at: number) => mock.titles.find((t) => t.SeriesId === shows[at]?.Id);
  const partOf = (t: (typeof films)[number] | undefined, part: number) => post('/Sessions/Playing/Progress', { ItemId: t?.Id, PositionTicks: Math.round((t?.RunTimeTicks ?? 48 * 60 * TICKS) * part) });
  for (const t of [films[0], films[7], first(0)]) await post(`/UserPlayedItems/${t?.Id}`);
  await partOf(films[3], 0.4);
  await partOf(first(1), 0.55);
}
