import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIRE_TV, JellyfinClient } from '@jellymind/jellyfin';
import { LIBRARY, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dvdRip, hasFfmpeg } from './sample.ts';

const canConvert = hasFfmpeg && spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout.includes('libx264');

describe.skipIf(!canConvert)('a DVD rip converted by the server for a Fire TV, with real video', () => {
  let mock: MockJellyfin;
  beforeAll(async () => {
    mock = await new MockJellyfin({ media: dvdRip(20), ffmpeg: 'ffmpeg' }).start();
  }, 60_000);
  afterAll(() => mock.stop());

  it('arrives as H.264 and AAC in pieces that follow each other', async () => {
    const client = new JellyfinClient(
      { url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: true, allowSignIn: false },
      { deviceId: 't', deviceName: 't', version: '0' },
    );
    await client.connect();
    const plan = await client.playback(LIBRARY[0]?.Id ?? '', FIRE_TV, { audioIndex: 2 });
    expect(plan.work).toBe('converted');
    const lines = async (url: string) => new TextDecoder().decode((await client.readStream(url)).data).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => new URL(l, url).href);
    const pieces = await lines((await lines(plan.url))[0] ?? '');
    expect(pieces).toHaveLength(7);
    const file = join(mkdtempSync(join(tmpdir(), 'jellymind-')), 'piece.ts');
    writeFileSync(file, (await client.readStream(pieces[2] ?? '')).data);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels:format=start_time,duration', '-of', 'json', file], { encoding: 'utf8' })) as
      { streams: { codec_name: string; channels?: number }[]; format: { start_time: string; duration: string } };
    expect(probe.streams.map((s) => s.codec_name)).toEqual(['h264', 'aac']);
    expect(probe.streams[1]?.channels).toBe(2);
    // The third piece of three seconds each. MPEG-TS adds up to a second and a half of its own.
    expect(Number(probe.format.start_time)).toBeGreaterThanOrEqual(6);
    expect(Number(probe.format.start_time)).toBeLessThan(8);
    expect(Number(probe.format.duration)).toBeCloseTo(3, 0);
    await client.stopConversion(plan.playSessionId);
    expect(mock.conversions).toEqual([]);
  }, 60_000);
});
