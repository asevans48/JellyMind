/** What the app talks to in a test: a mock Jellyfin with a viewer who has seen a few things, and a real JellyMind server. All on this machine. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Channel } from '@jellymind/app-logic';
import type { MineRow } from '@jellymind/contracts';
import { CLIPS, largeLibrary, MOCK_API_KEY, MOCK_USER, MockJellyfin, type MockMedia } from '@jellymind/jellyfin-mock';
import { settingsFor } from '../../server/test/load/loopback.ts';
import { freePort, ServerProcess } from '../../server/test/load/process.ts';

const TICKS = 10_000_000;
export interface Stand {
  mock: MockJellyfin;
  /** Port of the JellyMind server on this machine. */
  port: number;
  /** Keeps something for the viewer, as their computer would. */
  keep(...rows: MineRow[]): Promise<void>;
  /** The viewer's own channels, as the JellyMind server keeps them. */
  channels(): Promise<Channel[]>;
  /** The JellyMind server goes away, and comes back as it was. */
  away(): Promise<void>;
  back(): Promise<void>;
  stop(): Promise<void>;
}

/** `titles` asks for an invented library of that size instead of the usual small one. */
export async function openStand({ titles }: { titles?: number | undefined } = {}): Promise<Stand> {
  const { episode, dvd, silent } = clips();
  const mock = await new MockJellyfin({ png: true, media: episode, ffmpeg: 'ffmpeg', ...(titles ? { library: largeLibrary({ titles, seed: 1 }) } : {}) }).start();
  const folder = mkdtempSync(join(tmpdir(), 'jellymind tv '));
  let server: ServerProcess | undefined;
  const stop = async () => {
    await server?.end();
    await mock.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  const file = (name: string, media: MockMedia) => mock.files.set(mock.titles.find((t) => t.Name === name)?.Id ?? '', media);
  file('Second Sun', dvd);
  file('Cold Pier', silent);
  try {
    await haveSeenSome(mock);
    const port = await freePort();
    // Nothing answers at the address of the AI server, as in a home without one.
    const { settings, secrets } = settingsFor({ jellyfin: mock.url, ai: 'http://127.0.0.1:1', port, apiKey: MOCK_API_KEY, username: MOCK_USER.username, copyEveryHours: 0 });
    writeFileSync(join(folder, 'settings.env'), settings);
    writeFileSync(join(folder, 'secrets.env'), secrets, { mode: 0o600 });
    const back = async () => {
      const now = (server = new ServerProcess(folder, undefined));
      await now.until('the server answers', () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false), 120);
    };
    await back();
    return { mock, port, stop, back, away: async () => void (await server?.stop()), keep: (...rows) => keep(mock, port, rows), channels: () => channels(mock, port) };
  } catch (e) {
    await stop();
    throw e;
  }
}

const json = { 'Content-Type': 'application/json' };
/** Asks as the viewer would from another device. */
async function asAnother(mock: MockJellyfin, port: number, route: string, body?: unknown): Promise<unknown> {
  const signed = await fetch(`${mock.url}/Users/AuthenticateByName`, {
    method: 'POST', headers: { ...json, Authorization: 'MediaBrowser Client="test", Device="test", DeviceId="another", Version="0"' }, body: JSON.stringify({ Username: MOCK_USER.username, Pw: MOCK_USER.password }),
  }).then((r) => r.json()) as { AccessToken: string };
  const answer = await fetch(`http://127.0.0.1:${port}/v1/${route}`, { headers: { ...json, Authorization: `Bearer ${signed.AccessToken}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  if (!answer.ok) throw new Error(`The JellyMind server answered ${answer.status}: ${await answer.text()}`);
  return ((await answer.json()) as { ok?: unknown }).ok;
}
const keep = async (mock: MockJellyfin, port: number, rows: MineRow[]) => void (await asAnother(mock, port, 'mine/put', { rows }));
const channels = async (mock: MockJellyfin, port: number) => ((await asAnother(mock, port, 'mine')) as { channels: { channel: Channel }[] }).channels.map((c) => c.channel);

/** Jellyfin keeps no place in anything shorter than five minutes. */
export const SECONDS = 400;
/**
 * Real files, made once and kept for the next run. Every title is a file that a Fire TV plays as it is, except a DVD rip
 * that has to be converted, and one of which Jellyfin knows less than the truth: its sound is AC-3, and for that Vega
 * stays black without an error.
 */
function clips(): { episode: MockMedia; dvd: MockMedia; silent: MockMedia } {
  const folder = join(tmpdir(), 'jellymind tv clips 1');
  mkdirSync(folder, { recursive: true });
  const make = (name: string, ...options: string[]): string => {
    const file = join(folder, name);
    const part = join(folder, `part-${name}`);
    if (!existsSync(file)) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', ...options, part]);
      renameSync(part, file);
    }
    return file;
  };
  const picture = (size: string, rate: string) => ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${SECONDS}`, '-f', 'lavfi', '-i', `sine=330:d=${SECONDS}`];
  const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-b:v', '2M', '-g', '60', '-ac', '2'];
  const mp4 = CLIPS['MP4, H.264 + AAC'];
  return {
    episode: { ...mp4, seconds: SECONDS, file: make('episode.mp4', ...picture('1280x720', '30'), ...h264, '-c:a', 'aac', '-movflags', '+faststart') },
    silent: { ...mp4, seconds: SECONDS, file: make('silent.mp4', ...picture('1280x720', '30'), ...h264, '-c:a', 'ac3', '-movflags', '+faststart') },
    dvd: {
      container: 'mkv', seconds: SECONDS,
      file: make('dvd.mkv', ...picture('720x480', '30000/1001'), '-f', 'lavfi', '-i', `sine=880:d=${SECONDS}`, '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg2video', '-flags', '+ildct+ilme', '-b:v', '1500k', '-c:a', 'ac3', '-ac', '2'),
      streams: [
        { Type: 'Video', Codec: 'mpeg2video', Index: 0, IsInterlaced: true, Height: 480, Width: 720 },
        { Type: 'Audio', Codec: 'ac3', Index: 1, Channels: 2, IsDefault: true, DisplayTitle: 'English - Dolby Digital' }, { Type: 'Audio', Codec: 'ac3', Index: 2, Channels: 2, DisplayTitle: 'Commentary' },
        { Type: 'Subtitle', Codec: 'subrip', Index: 3, DisplayTitle: 'English' }, { Type: 'Subtitle', Codec: 'subrip', Index: 4, DisplayTitle: 'French', IsExternal: true },
      ],
    },
  };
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
  const partOf = (t: (typeof films)[number] | undefined, part: number) => post('/Sessions/Playing/Progress', { ItemId: t?.Id, PositionTicks: Math.round(SECONDS * TICKS * part) });
  for (const t of [films[0], films[7], first(0)]) await post(`/UserPlayedItems/${t?.Id}`);
  await partOf(films[3], 0.4);
  await partOf(first(1), 0.55);
}
