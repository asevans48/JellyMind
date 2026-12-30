import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { CLIPS, LIBRARY, MOCK_API_KEY, MockJellyfin, USER_ID } from '@jellymind/jellyfin-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FLAG } from './convert-check.ts';

let mock: MockJellyfin;
const movies = LIBRARY.filter((i) => i.Type === 'Movie');
beforeEach(async () => {
  mock = await new MockJellyfin({ media: CLIPS['MKV, MPEG-2 + AC-3'] }).start();
});
afterEach(() => mock.stop());

/** As its owner runs it. Asynchronous, so that the mock in this process can answer. */
const run = async (script: string, ...args: string[]) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JELLYMIND_')));
  const child = spawn(process.execPath, [join(import.meta.dirname, script), ...args], {
    env: { ...env, JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' },
  });
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d: Buffer) => (said += d.toString()));
  const code = await new Promise((done) => child.once('close', done));
  return { said, code };
};
/** Nothing that tells what is in the library or where it is. */
const expectDiscreet = (said: string) => {
  for (const secret of [MOCK_API_KEY, mock.url, '127.0.0.1', '/media/', ...LIBRARY.map((i) => i.Name), ...LIBRARY.map((i) => i.Id)]) expect(said).not.toContain(secret);
};

describe('the survey', () => {
  it('counts what a Fire TV needs, with nothing but reads', async () => {
    Object.values(CLIPS).slice(0, 5).forEach((clip, i) => mock.files.set(movies[i]?.Id ?? '', clip));
    mock.files.set(movies[5]?.Id ?? '', { ...CLIPS['MP4, H.264 + AAC'], source: { MediaStreams: [] } });
    const { said, code } = await run('survey.ts');
    expect(said.split('\n').map((l) => l.trim())).toEqual([
      'Movies: 18 files of 18 titles', '2 play as they are', '1 repackaged', '2 sound converted', '12 fully converted', '1 not examined by Jellyfin, or not a local file',
      'by video format: mpeg2video 12, h264 4, hevc 1, other 1',
      'Episodes: 6 files of 6 titles', '0 play as they are', '0 repackaged', '0 sound converted', '6 fully converted', '0 not examined by Jellyfin, or not a local file',
      'by video format: mpeg2video 6',
      `${mock.requests.length} requests, all GET`, '',
    ]);
    expect(code).toBe(0);
    expect(mock.requests.every((r) => r.method === 'GET')).toBe(true);
    expectDiscreet(said);
  }, 30_000);
});

describe('the conversion check', () => {
  it('does nothing without the flag, and says what it would do', async () => {
    const { said, code } = await run('convert-check.ts');
    expect(code).toBe(2);
    expect(said).toContain('convert the beginning of one movie or episode');
    expect(said).toContain(FLAG);
    expect(mock.requests).toEqual([]);
  }, 30_000);
  it('converts the beginning of a title, and leaves nothing running', async () => {
    const { said, code } = await run('convert-check.ts', FLAG);
    expect(said).toMatch(/^yes {2}a file that needs full conversion\nyes {2}Jellyfin says how to play it: converted, answered in \d+ ms, reasons .*VideoCodecNotSupported/);
    expect(said).toMatch(/yes {2}first piece of video: \d+ KB in \d+ ms\nyes {2}Jellyfin accepted the request to stop/);
    expect(code).toBe(0);
    expect(mock.requests.some((r) => r.route.includes('hls1'))).toBe(true);
    expect(mock.conversions).toEqual([]);
    expectDiscreet(said);
  }, 30_000);
  it('picks among episodes only when asked to', async () => {
    const asked = () => mock.requests.find((r) => r.path.endsWith('/PlaybackInfo'))?.path.split('/')[2];
    const kind = (id: string | undefined) => LIBRARY.find((i) => i.Id.replaceAll('-', '') === id?.replaceAll('-', ''))?.Type;
    expect((await run('convert-check.ts', FLAG)).code).toBe(0);
    expect(kind(asked())).toBe('Movie');
    mock.requests.length = 0;
    const { said, code } = await run('convert-check.ts', FLAG, '--episode');
    expect(code).toBe(0);
    expect(kind(asked())).toBe('Episode');
    expect(mock.conversions).toEqual([]);
    expectDiscreet(said);
  }, 60_000);
  it('says so when the account may not convert', async () => {
    mock.rights.set(USER_ID, { video: false, sound: false, repackage: false });
    const { said, code } = await run('convert-check.ts', FLAG);
    expect(said).toContain('no   Jellyfin says how to play it (This Jellyfin account may not convert video)');
    expect(code).toBe(1);
    expectDiscreet(said);
  }, 30_000);
});
