import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cue } from '@jellymind/app-logic';
import { JellyfinClient } from '@jellymind/jellyfin';
import { LIBRARY, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { LibraryService } from '@jellymind/viewer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegArguments, MediaServer } from '../src/main/media.ts';
import { openPlayback } from '../src/main/playback.ts';
import { dvdRip, hasFfmpeg } from './sample.ts';

const film = { url: '', video: 'h264', interlaced: false, height: 1080, subtitles: ['subrip', 'dvd_subtitle'] };
const has = (args: string[], ...want: string[]) => ` ${args.join(' ')} `.includes(` ${want.join(' ')} `);

describe('ffmpeg arguments', () => {
  it('copies H.264 only from the very start', () => {
    expect(has(ffmpegArguments(film, 'in', 0, 0, undefined), '-c:v', 'copy')).toBe(true);
    expect(has(ffmpegArguments(film, 'in', 90, 0, undefined), '-c:v', 'copy')).toBe(false);
  });
  it('sends text subtitles separately and draws picture subtitles in', () => {
    expect(has(ffmpegArguments(film, 'in', 0, 0, 0), '-c:s', 'webvtt')).toBe(true);
    const drawn = ffmpegArguments(film, 'in', 0, 0, 1).join(' ');
    expect(drawn).toContain('[0:s:1]overlay');
    expect(drawn).not.toContain('copy');
  });
});

describe.skipIf(!hasFfmpeg)('converting a DVD rip on this machine', () => {
  let mock: MockJellyfin;
  let media: MediaServer;
  let library: LibraryService;
  let client: JellyfinClient;
  const cues: { run: number; cue: Cue }[] = [];
  const id = LIBRARY[0]?.Id ?? '';

  beforeAll(async () => {
    mock = await new MockJellyfin({ media: dvdRip() }).start();
    client = new JellyfinClient(
      { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false },
      { deviceId: 't', deviceName: 't', version: '0' },
    );
    await client.connect();
    library = new LibraryService(client);
    await library.load();
    media = await new MediaServer(client, () => 'ffmpeg', (_, run, list) => cues.push(...list.map((cue) => ({ run, cue })))).start();
  }, 60_000);
  afterAll(async () => {
    media.stop();
    await mock.stop();
  });
  const open = () => openPlayback(client, library, media, id, { hevc: false });

  it('knows the file needs converting, and describes its tracks', async () => {
    const p = await open();
    expect(p).toMatchObject({ direct: false, duration: 400, intro: { start: 2, end: 8 } });
    expect(p.audio.map((t) => t.label)).toEqual(['English - Dolby Digital', 'Commentary']);
    expect(p.subtitles.map((t) => t.label)).toEqual(['English']);
  });

  it('produces H.264 and AAC from the middle, with subtitles in step', async () => {
    const p = await open();
    const r = await fetch(`${media.base}/play/${p.key}?t=370&a=1&s=0&n=7`);
    const out = join(mkdtempSync(join(tmpdir(), 'jellymind-')), 'out.mp4');
    writeFileSync(out, Buffer.from(await r.arrayBuffer()));
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,field_order:format=duration', '-of', 'json', out], { encoding: 'utf8' }),
    ) as { streams: { codec_name: string }[]; format: { duration: string } };
    expect(probe.streams.map((s) => s.codec_name)).toEqual(['h264', 'aac']);
    expect(Number(probe.format.duration)).toBeCloseTo(30, 0);
    const mine = cues.filter((c) => c.run === 7).map((c) => c.cue);
    expect(mine.map((c) => c.text)).toEqual(['Line at 371 seconds', 'Line at 381 seconds', 'Line at 391 seconds']);
    expect(mine[0]?.start).toBeCloseTo(371, 1);
  }, 30_000);

  it('says what is missing when there is no ffmpeg, before anything is opened', async () => {
    const without = await new MediaServer(client, () => undefined).start();
    try {
      await expect(openPlayback(client, library, without, id, { hevc: false })).rejects.toThrow('needs ffmpeg');
    } finally {
      without.stop();
    }
  });

  it('serves the original in pieces, exactly', async () => {
    const p = await open();
    const whole = Buffer.from(await (await fetch(`${media.base}/src/${p.key}`)).arrayBuffer());
    const part = await fetch(`${media.base}/src/${p.key}`, { headers: { Range: 'bytes=1500000-4000000' } });
    expect(part.status).toBe(206);
    expect(Buffer.from(await part.arrayBuffer()).equals(whole.subarray(1_500_000, 4_000_001))).toBe(true);
  });

  it('refuses unknown keys, closed keys and foreign host names', async () => {
    const p = await open();
    expect((await fetch(`${media.base}/src/nope`)).status).toBe(404);
    const foreign = await new Promise<number | undefined>((done) => {
      request(`${media.base}/src/${p.key}`, { headers: { Host: 'evil.test' } }, (r) => done(r.resume().statusCode)).end();
    });
    expect(foreign).toBe(404);
    media.close(p.key);
    expect((await fetch(`${media.base}/src/${p.key}`)).status).toBe(404);
  });

  it('sent the server nothing but reads', () => expect(mock.writes).toEqual([]));
});
