import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findFfmpeg, noFfmpeg, type Machine } from '../src/main/ffmpeg.ts';
import { missingRuntime, windowsIn, type Windows } from '../src/main/runtime.ts';
import { ffmpegIn, INTEL_ONNXRUNTIME, noticesOf, outputs, programIn, RUNTIME, shipsFfmpeg, TARGETS, wanted } from '../shipping.ts';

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
  it('leaves out what only a graphics card needs on Windows, and nothing the processor needs', () => {
    const folder = '\\bin\\napi-v6\\win32\\x64\\';
    const kept = ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll', 'onnxruntime.dll', 'onnxruntime_binding.node'].filter((f) => wanted(folder + f, 'win32-x64', () => []));
    expect(kept).toEqual(['onnxruntime.dll', 'onnxruntime_binding.node']);
    expect(wanted('/duckdb.dll', 'win32-x64', () => [])).toBe(true);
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

describe('ONNX Runtime', () => {
  const own = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as { dependencies: Record<string, string> };
  const version = own.dependencies['onnxruntime-node'] ?? '';
  it('comes with the notices of each version that is shipped', () => {
    for (const v of [version, INTEL_ONNXRUNTIME[0]?.version ?? '']) {
      const file = join(import.meta.dirname, '../licences', noticesOf(v));
      expect(existsSync(file), file).toBe(true);
      expect(readFileSync(file, 'utf8')).toMatch(/^THIRD PARTY SOFTWARE NOTICES AND INFORMATION/);
    }
  });
  it('needs the C++ runtime that the app and the installer look for, and no other files', () => {
    const files = ['onnxruntime.dll', 'onnxruntime_binding.node'].map((f) => programFile(join(import.meta.dirname, '../node_modules/onnxruntime-node/bin/napi-v6/win32/x64', f)));
    expect([...new Set(files.flatMap((f) => f.needs))].filter((n) => /^(msvcp|vcruntime|concrt|vcomp)/i.test(n)).toSorted()).toEqual(RUNTIME.files.toSorted());
    for (const { compiler } of files) expect(compiler).toBeLessThanOrEqual(RUNTIME.major * 1000 + RUNTIME.minor);
  });
});

describe('the C++ runtime on Windows', () => {
  const windows = (version?: string, without?: string): Windows => ({ has: (f) => f !== without, version: () => version });
  it('is named with its address when a file of it is missing', () => {
    for (const f of RUNTIME.files) expect(missingRuntime('win32', windows('v14.50.1.0', f))).toContain(`which is not on this computer. Install it from ${RUNTIME.address}`);
  });
  it('is asked to be newer when it is older than the compiler', () => {
    expect(missingRuntime('win32', windows('v14.29.30153.00'))).toContain('need a newer version of');
    expect(missingRuntime('win32', windows('v14.44.35211.00'))).toBeUndefined();
    expect(missingRuntime('win32', windows('v14.50.35719.00'))).toBeUndefined();
  });
  it('is not blamed when it is there, or on other systems', () => {
    expect(missingRuntime('win32', windows())).toBeUndefined();
    expect(missingRuntime('darwin', { has: () => false, version: () => undefined })).toBeUndefined();
  });
  it.runIf(process.platform === 'win32')('is found on this computer, and missed in an empty folder', () => {
    expect(missingRuntime()).toBeUndefined();
    expect(missingRuntime('win32', windowsIn(import.meta.dirname))).toContain(RUNTIME.address);
  });
});

/** Which files a 64-bit Windows program loads at once, and the version of the compiler that made it, such as 14044. */
function programFile(path: string): { needs: string[]; compiler: number } {
  const d = readFileSync(path);
  const at = d.readUInt32LE(60);
  const sections = Array.from({ length: d.readUInt16LE(at + 6) }, (_, i) => at + 24 + d.readUInt16LE(at + 20) + 40 * i)
    .map((s) => ({ start: d.readUInt32LE(s + 12), size: Math.max(d.readUInt32LE(s + 8), d.readUInt32LE(s + 16)), file: d.readUInt32LE(s + 20) }));
  const place = (address: number) => {
    const s = sections.find((x) => address >= x.start && address < x.start + x.size);
    return s ? address - s.start + s.file : 0;
  };
  const needs: string[] = [];
  for (let entry = place(d.readUInt32LE(at + 24 + 112 + 8)); d.readUInt32LE(entry + 12); entry += 20) {
    const name = place(d.readUInt32LE(entry + 12));
    needs.push(d.toString('latin1', name, d.indexOf(0, name)));
  }
  return { needs, compiler: d.readUInt8(at + 26) * 1000 + d.readUInt8(at + 27) };
}
