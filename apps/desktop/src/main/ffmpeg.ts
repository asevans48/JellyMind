import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ffmpegIn } from '../../shipping.ts';

export interface Machine { platform: NodeJS.Platform; arch: string; exists(file: string): boolean; /** Whether a program of that name can be started. */ starts(name: string): boolean }
const here: Machine = {
  platform: process.platform, arch: process.arch, exists: existsSync,
  starts: (name) => spawnSync(name, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0,
};

/**
 * The one named in the settings, the app's own, or else the machine's. Apps opened from the Finder do not get the
 * shell's PATH, so the usual places are tried too.
 */
export function findFfmpeg(shipped: (name: string) => string, named: string | undefined, { platform, arch, exists, starts }: Machine = here): string | undefined {
  const usual = platform === 'win32' ? [] : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  return [named, shipped(ffmpegIn(`${platform}-${arch}`)), ...usual].find((p) => p && exists(p)) ?? (starts('ffmpeg') ? 'ffmpeg' : undefined);
}

export const noFfmpeg = (platform: NodeJS.Platform = process.platform): string =>
  platform === 'linux'
    ? 'This video has to be converted, and that needs ffmpeg, which is not on this computer. Install the package called ffmpeg, then play the video again'
    : 'This video has to be converted, and that needs ffmpeg, which was not found on this computer. Installing JellyMind again brings its own back';
