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

/**
 * What ONNX Runtime uses to run models on a graphics card under Windows. JellyMind runs them on the processor. The library
 * only opens these when a graphics card is asked for, and they come under licences of their own.
 */
const FOR_GRAPHICS_CARDS = /[\\/]napi-v\d+[\\/]win32[\\/]\w+[\\/](?:DirectML|dxcompiler|dxil)\.dll$/i;

/** Whether a file of a compiled package belongs in the app for this system. `file` is its path in the package. */
export function wanted(file: string, target: string, files: (folder: string) => string[]): boolean {
  if (/(^|[\\/])node_modules([\\/]|$)/.test(file)) return false;
  if (FOR_GRAPHICS_CARDS.test(file)) return false;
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

/** The notices of other people's code inside ONNX Runtime, as Microsoft published them with that version. */
export const noticesOf = (version: string): string => `onnxruntime-${version}-ThirdPartyNotices.txt`;

/**
 * Microsoft's Visual C++ runtime, which ONNX Runtime needs on Windows. It is not shipped. The version is that of the compiler
 * that made ONNX Runtime: an older runtime may not do. Microsoft names these places in the registry for finding out which
 * one is installed: https://learn.microsoft.com/cpp/windows/redistributing-visual-cpp-files
 */
export const RUNTIME = {
  major: 14, minor: 44,
  files: ['MSVCP140.dll', 'MSVCP140_1.dll', 'MSVCP140_ATOMIC_WAIT.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll'],
  keys: ['SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64', 'SOFTWARE\\Wow6432Node\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64'],
  address: 'https://aka.ms/vc14/vc_redist.x64.exe',
};
