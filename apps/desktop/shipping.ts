/**
 * What differs between the systems that the app is packaged for: what goes in, where things are, what comes out.
 * Apart from package.ts, which does the work, so that it can be tested on any of them.
 */
import { join } from 'node:path';

type System = NodeJS.Platform;

/** Each is packaged on its own kind of machine. */
export const TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64'];

/** The program to start in a packaged app, which is one folder on every system. */
export const programIn = (app: string, system: System): string =>
  join(app, system === 'darwin' ? 'Contents/MacOS/JellyMind' : system === 'win32' ? 'JellyMind.exe' : 'JellyMind');
/** The folder with what the app needs beside its code. */
export const resourcesIn = (app: string, system: System): string => join(app, system === 'darwin' ? 'Contents/Resources' : 'resources');

/** The app's own ffmpeg, in a repository or in a packaged app. */
export const ffmpegIn = (target: string): string => `vendor/ffmpeg-${target}/ffmpeg${target.startsWith('win32') ? '.exe' : ''}`;
/** On Linux no H.264 encoder may be shipped with this licence, needs no special hardware and nothing else, so the machine's ffmpeg is used. */
export const shipsFfmpeg = (system: System): boolean => system !== 'linux';

/** The files that are given to people. The Windows installer is only made where the tool for it is. */
export const outputs = (name: string, version: string, target: string): { archive: string; installer?: string } => {
  const base = `${name}-${version}-${target}`;
  if (target.startsWith('darwin')) return { archive: `${base}.dmg` };
  return target.startsWith('win32') ? { archive: `${base}.zip`, installer: `${base}-setup.exe` } : { archive: `${base}.tar.gz` };
};

/** Compiled files cannot be run from inside the archive that holds the code, so they are kept beside it. */
export const UNPACKED = '**/*.{node,dylib,dll,so,so.*}';

/** Whether a file of a compiled package belongs in the app for this system. `file` is its path in the package. */
export function wanted(file: string, target: string, files: (folder: string) => string[]): boolean {
  if (/(^|[\\/])node_modules([\\/]|$)/.test(file)) return false;
  // onnxruntime carries the files of every system.
  const [, system, arch] = /[\\/]napi-v\d+[\\/]([^\\/]+)(?:[\\/]([^\\/]+))?/.exec(file) ?? [];
  if (system && target !== [system, arch ?? target.split('-')[1]].join('-')) return false;
  // On macOS it can have the same library twice, and then the short name is the one that is loaded.
  const [, folder = '', major] = /^(.*[\\/])libonnxruntime\.(\d+)\.\d+\.\d+\.dylib$/.exec(file) ?? [];
  return !major || !files(folder).includes(`libonnxruntime.${major}.dylib`);
}

/** The last version with files for Macs with an Intel processor. The checksums are those in npm's registry. */
export const INTEL_ONNXRUNTIME = [
  { name: 'onnxruntime-node', version: '1.23.2', sha512: 'OBTsG0W8ddBVOeVVVychpVBS87A9YV5sa2hJ6lc025T97Le+J4v++PwSC4XFs1C62SWyNdof0Mh4KvnZgtt4aw==' },
  { name: 'onnxruntime-common', version: '1.23.2', sha512: '5LFsC9Dukzp2WV6kNHYLNzp8sT6V02IubLCbzw2Xd6X5GOlr65gAX6xiJwyi2URJol/s71gaQLC5F2C25AAR2w==' },
];
export const INTEL_ONNXRUNTIME_FOLDER = `onnxruntime-${INTEL_ONNXRUNTIME[0]?.version}-darwin-x64`;
