/**
 * Runs build-ffmpeg.sh in the shell it needs on this system.
 *   node scripts/build-ffmpeg.ts
 * On Windows that is MSYS2, in C:\msys64 unless MSYS2 says otherwise. The packages it needs are fetched by its own
 * package manager.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const script = join(import.meta.dirname, 'build-ffmpeg.sh');
const run = (program: string, args: string[], env: Record<string, string> = {}) => {
  const { status, error } = spawnSync(program, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
};
if (process.platform === 'win32') {
  const bash = join(process.env['MSYS2'] ?? 'C:\\msys64', 'usr/bin/bash.exe');
  if (!existsSync(bash)) throw new Error('MSYS2 was not found. Get it from https://www.msys2.org');
  const shell = (command: string, ...args: string[]) => run(bash, ['-lc', command, 'bash', ...args], { MSYSTEM: 'UCRT64', CHERE_INVOKING: '1' });
  shell('pacman -Sy --noconfirm --needed curl tar xz make diffutils mingw-w64-ucrt-x86_64-{gcc,nasm,zlib}');
  shell('bash "$(cygpath -u "$1")"', script);
} else run('bash', [script]);
