import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findFfmpeg, noFfmpeg, type Machine } from '../src/main/ffmpeg.ts';
import { ffmpegIn, outputs, programIn, shipsFfmpeg, TARGETS, wanted } from '../shipping.ts';

const slashes = (p: string) => p.replaceAll('\\', '/');

describe('what is packaged', () => {
  it('has a name for each system that does not clash with another', () => {
    const names = TARGETS.flatMap((t) => Object.values(outputs('JellyMind', '1.2.3', t)));
    expect(names).toEqual([
      'JellyMind-1.2.3-darwin-arm64.dmg', 'JellyMind-1.2.3-darwin-x64.dmg', 'JellyMind-1.2.3-win32-x64.zip', 'JellyMind-1.2.3-win32-x64-setup.exe',
      'JellyMind-1.2.3-linux-x64.tar.gz',
    ]);
  });
  it('is started by the program each system expects', () => {
    expect((['darwin', 'win32', 'linux'] as const).map((s) => slashes(programIn('out/App', s)))).toEqual(['out/App/Contents/MacOS/JellyMind', 'out/App/JellyMind.exe', 'out/App/JellyMind']);
  });
  it('is made for the same systems on GitHub', () => {
    const workflow = readFileSync(join(import.meta.dirname, '../../../.github/workflows/release.yml'), 'utf8');
    expect([...workflow.matchAll(/target: ([a-z0-9]+-[a-z0-9]+)/g)].map((m) => m[1])).toEqual(TARGETS);
  });
  it('holds the compiled files of its own system only', () => {
    const bin = '/bin/napi-v6';
    const files = [
      `${bin}`, `${bin}/darwin`, `${bin}/darwin/x64`, `${bin}/darwin/arm64/onnxruntime_binding.node`, `${bin}/darwin/x64/onnxruntime_binding.node`,
      `${bin}/win32/x64/onnxruntime.dll`, `${bin}/win32/arm64/onnxruntime.dll`, `${bin}/linux/x64/libonnxruntime.so.1`, '/dist/index.js', '/node_modules/other/index.js',
    ];
    const kept = (target: string) => files.filter((f) => /\.\w+$/.test(f) && wanted(f, target, () => []));
    expect(kept('linux-x64')).toEqual([`${bin}/linux/x64/libonnxruntime.so.1`, '/dist/index.js']);
    expect(kept('win32-x64')).toEqual([`${bin}/win32/x64/onnxruntime.dll`, '/dist/index.js']);
    expect(kept('darwin-x64')).toEqual([`${bin}/darwin/x64/onnxruntime_binding.node`, '/dist/index.js']);
    // Folders on the way are copied too, whichever slash the system has.
    expect(['', bin, `${bin}/darwin`, '\\bin\\napi-v6\\darwin\\x64'].every((f) => wanted(f, 'darwin-x64', () => []))).toBe(true);
    expect(wanted('\\bin\\napi-v6\\win32\\arm64', 'win32-x64', () => [])).toBe(false);
  });
  it('holds a library once, and never drops the only copy', () => {
    const file = '/bin/napi-v6/darwin/arm64/libonnxruntime.1.31.1.dylib';
    expect(wanted(file, 'darwin-arm64', () => ['libonnxruntime.1.31.1.dylib', 'libonnxruntime.1.dylib'])).toBe(false);
    expect(wanted(file, 'darwin-arm64', () => ['libonnxruntime.1.31.1.dylib'])).toBe(true);
  });
});

describe('finding ffmpeg', () => {
  const machine = (platform: NodeJS.Platform, there: string[], starts = false): Machine => ({ platform, arch: 'x64', exists: (f) => there.includes(slashes(f)), starts: () => starts });
  const shipped = (name: string) => `/app/${name}`;
  it('takes the one named in the settings, then its own, then the one of the machine', () => {
    const all = ['/mine/ffmpeg', '/app/vendor/ffmpeg-darwin-x64/ffmpeg', '/usr/local/bin/ffmpeg'];
    expect(findFfmpeg(shipped, '/mine/ffmpeg', machine('darwin', all))).toBe(all[0]);
    expect(findFfmpeg(shipped, undefined, machine('darwin', all))).toBe(all[1]);
    expect(findFfmpeg(shipped, undefined, machine('darwin', all.slice(2)))).toBe(all[2]);
  });
  it('knows that a program has another name on Windows', () => {
    expect(ffmpegIn('win32-x64')).toBe('vendor/ffmpeg-win32-x64/ffmpeg.exe');
    expect(findFfmpeg(shipped, undefined, machine('win32', ['/app/vendor/ffmpeg-win32-x64/ffmpeg.exe']))).toBe('/app/vendor/ffmpeg-win32-x64/ffmpeg.exe');
  });
  it('uses the one on the PATH last, and says when there is none', () => {
    expect(findFfmpeg(shipped, undefined, machine('linux', ['/usr/bin/ffmpeg'], true))).toBe('/usr/bin/ffmpeg');
    expect(findFfmpeg(shipped, undefined, machine('linux', [], true))).toBe('ffmpeg');
    expect(findFfmpeg(shipped, undefined, machine('linux', []))).toBeUndefined();
    expect(shipsFfmpeg('linux')).toBe(false);
    expect(noFfmpeg('linux')).toContain('Install the package called ffmpeg');
  });
});
