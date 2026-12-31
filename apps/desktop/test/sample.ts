import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MockMedia } from '@jellymind/jellyfin-mock';

export const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

/** Made before by this file, for a machine that has no ffmpeg of its own to make it with: `node apps/desktop/test/sample.ts <file>`. */
const ready = process.env['JELLYMIND_TEST_SAMPLE'];

/** A made-up DVD rip: interlaced MPEG-2, two AC-3 tracks and text subtitles. */
export function dvdRip(seconds = 400): MockMedia {
  const file = (seconds === 400 && ready) || make(seconds);
  return {
    file, container: 'mkv', seconds,
    streams: [
      { Type: 'Video', Codec: 'mpeg2video', Index: 0, IsInterlaced: true, Height: 480, Width: 720 },
      { Type: 'Audio', Codec: 'ac3', Index: 1, DisplayTitle: 'English - Dolby Digital' },
      { Type: 'Audio', Codec: 'ac3', Index: 2, DisplayTitle: 'Commentary' },
      { Type: 'Subtitle', Codec: 'subrip', Index: 3, DisplayTitle: 'English' },
    ],
  };
}

function make(seconds: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'jellymind-sample-'));
  const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
  const srt = Array.from({ length: seconds / 10 }, (_, i) => `${i + 1}\n${stamp(i * 10 + 1)} --> ${stamp(i * 10 + 4)}\nLine at ${i * 10 + 1} seconds\n`);
  writeFileSync(join(dir, 'subs.srt'), srt.join('\n'));
  const file = join(dir, 'sample.mkv');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=720x480:r=30000/1001:d=${seconds}`, '-f', 'lavfi', '-i', `sine=440:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=880:d=${seconds}`, '-i', join(dir, 'subs.srt'), '-map', '0', '-map', '1', '-map', '2', '-map', '3',
    '-c:v', 'mpeg2video', '-flags', '+ildct+ilme', '-b:v', '1500k', '-c:a', 'ac3', '-c:s', 'srt', file,
  ]);
  return file;
}

if (import.meta.main) copyFileSync(make(400), process.argv[2] ?? 'sample.mkv');
