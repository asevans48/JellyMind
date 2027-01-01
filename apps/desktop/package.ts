/**
 * Packages the built app, with the models and ffmpeg inside, for the system it runs on.
 *   node apps/desktop/package.ts [--test]
 * In out/: a disk image on macOS; a .zip on Windows, and an installer if Inno Setup is there; a .tar.gz on Linux.
 * `--test` puts the app itself in out/test/ instead, keeps the switch that lets the end-to-end checks drive it, puts in
 * what keeps it off the screen while they do, and prints the program to start as its last line.
 *
 * Nothing is signed with a developer account, so macOS and Windows ask before opening a downloaded copy.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';
import { packager } from '@electron/packager';
import { BUILT_IN, SPEECH_BUILT_IN } from '@jellymind/ai';
import { ftsExtensionIn } from '@jellymind/store-duckdb';
import { licenceOf, type Licence } from './licence.ts';
import { ffmpegIn, INTEL_ONNXRUNTIME_FOLDER, noticesOf, outputs, programIn, resourcesIn, RUNTIME, shipsFfmpeg, TARGETS, UNPACKED, wanted } from './shipping.ts';

const here = import.meta.dirname;
const root = join(here, '../..');
const testing = process.argv.includes('--test');
const own = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string; productName: string };
const system = process.platform;
const mac = system === 'darwin';
const target = `${system}-${process.arch}`;
if (!TARGETS.includes(target)) throw new Error(`The app is not packaged for ${target}, only for ${TARGETS.join(', ')}`);
const name = own.productName;

const work = mkdtempSync(join(tmpdir(), 'jellymind-package-'));
try {
  // What the app needs beside its code. Named one by one, so nothing else in these folders can slip in.
  const resources = join(work, 'resources');
  const vendor = join(root, 'vendor');
  const extension = dirname(ftsExtensionIn(vendor));
  const ffmpeg = shipsFfmpeg(system) ? dirname(join(root, ffmpegIn(target))) : undefined;
  const models = [BUILT_IN.name, SPEECH_BUILT_IN.name].map((m) => join(root, 'models', m));
  for (const [folder, from] of [...models.map((m) => ['models', m]), ['vendor', extension], ...(ffmpeg ? [['vendor', ffmpeg]] : [])] as [string, string][]) {
    if (!existsSync(from)) throw new Error(`${from} is missing. Run: pnpm model && pnpm ffmpeg`);
    cpSync(from, join(resources, folder, basename(from)), { recursive: true });
  }

  // pnpm's node_modules is made of links, so the compiled packages are copied into a plain tree.
  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  cpSync(join(here, 'dist'), join(app, 'dist'), { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'jellymind', productName: name, version: own.version, type: 'module', main: testing ? 'dist/test.js' : 'dist/main.js' }));
  if (testing) {
    cpSync(join(here, 'test/unseen.cjs'), join(app, 'dist/unseen.cjs'));
    writeFileSync(join(app, 'dist/test.js'), "import './unseen.cjs';\nawait import('./main.js');\n");
  }
  const packages = JSON.parse(readFileSync(join(here, 'dist/packages.json'), 'utf8')) as Licence[];
  rmSync(join(app, 'dist/packages.json'));
  const copy = (pkg: string, from: string): string => {
    const dir = realpathSync(join(from, 'node_modules', pkg));
    cpSync(dir, join(app, 'node_modules', pkg), {
      recursive: true, dereference: true, filter: (f) => wanted(f.slice(dir.length), target, (folder) => readdirSync(join(dir, folder))),
    });
    packages.push(licenceOf(dir));
    return dir.slice(0, dir.lastIndexOf(`${sep}node_modules${sep}`));
  };
  const bindings = copy('@duckdb/node-bindings', copy('@duckdb/node-api', here));
  copy(`@duckdb/node-bindings-${target}`, bindings);
  // Its newer versions have nothing for Intel's Macs.
  const intel = join(vendor, INTEL_ONNXRUNTIME_FOLDER);
  if (target === 'darwin-x64' && !existsSync(intel)) throw new Error(`${intel} is missing. Run: pnpm model`);
  copy('onnxruntime-common', copy('onnxruntime-node', target === 'darwin-x64' ? intel : here));

  const licences = join(resources, 'licences');
  // Each version of ONNX Runtime has its own, and a new one needs its own fetched: see licences/sources.txt.
  const notices = noticesOf(packages.find((p) => p.name === 'onnxruntime-node')?.version ?? '');
  if (!existsSync(join(here, 'licences', notices))) throw new Error(`${notices} is missing from apps/desktop/licences`);
  cpSync(join(here, 'licences'), licences, { recursive: true, filter: (f) => !f.endsWith('-ThirdPartyNotices.txt') || basename(f) === notices });
  if (ffmpeg) cpSync(join(ffmpeg, 'COPYING.LGPLv2.1'), join(licences, 'ffmpeg-LGPL-2.1.txt'));
  writeFileSync(join(licences, 'licences.txt'), [
    `${name} ${own.version} includes the software below.`,
    `Search model\n${readFileSync(join(models[0] as string, 'Notice.txt'), 'utf8').trim()}\nThe terms and the use restrictions that come with them are in gemma-terms.txt and gemma-prohibited-use.txt beside this file.`,
    `Speech model\n${SPEECH_BUILT_IN.name} by Useful Sensors, MIT licence. https://huggingface.co/${SPEECH_BUILT_IN.repository}`,
    ...(ffmpeg ? [`ffmpeg\n${readFileSync(join(ffmpeg, 'README.txt'), 'utf8').trim()}\nThe licence is in ffmpeg-LGPL-2.1.txt beside this file.`] : []),
    `ONNX Runtime\nIts licence is in onnxruntime-MIT.txt beside this file, and the notices for the software inside it are in ${notices}. Where both came from is in sources.txt.`,
    'Electron and Chromium\nTheir licences are in electron.txt and chromium.html beside this file.',
    ...packages.toSorted((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name} ${p.version} (${p.licence})\n${p.text}`),
  ].join(`\n\n${'-'.repeat(72)}\n\n`));

  if (system === 'linux') cpSync(join(here, 'icon/icon.png'), join(resources, 'icon.png'));
  const electronVersion = (createRequire(import.meta.url)('electron/package.json') as { version: string }).version;
  const [out] = await packager({
    dir: app, out: join(work, 'out'), electronVersion, name, prune: false, quiet: true, appVersion: own.version,
    asar: { unpack: UNPACKED }, extraResource: readdirSync(resources).map((r) => join(resources, r)),
    // Linux programs have no picture of their own: the window shows the one in the resources.
    ...(mac ? { icon: drawIcns() } : system === 'win32' ? { icon: join(here, 'icon/icon.ico') } : {}),
    win32metadata: { CompanyName: name, FileDescription: name, ProductName: name },
    appBundleId: 'app.jellymind.desktop', appCategoryType: 'public.app-category.entertainment',
    extendInfo: {
      // What ONNX Runtime was built for, which is later than what Electron needs.
      LSMinimumSystemVersion: target === 'darwin-x64' ? '13.4' : '14.0',
      NSMicrophoneUsageDescription: 'JellyMind listens while you hold the microphone button, and writes down what you said on this computer.',
      NSLocalNetworkUsageDescription: 'JellyMind connects to your Jellyfin server.',
      // Home servers mostly speak plain HTTP.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      // No place in the Dock, which macOS would give it before any of its code runs.
      ...(testing ? { LSUIElement: true } : {}),
    },
  }) as [string];
  // Electron's own licences come beside a macOS app, and in the folder of the others, where nobody would look for them.
  const bundle = mac ? join(out, `${name}.app`) : out;
  const inside = join(resourcesIn(bundle, system), 'licences');
  renameSync(join(out, 'LICENSE'), join(inside, 'electron.txt'));
  renameSync(join(out, 'LICENSES.chromium.html'), join(inside, 'chromium.html'));

  await flipFuses(mac ? bundle : programIn(bundle, system), {
    version: FuseVersion.V1,
    // The app cannot be used to run other code with its permissions, such as the microphone.
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: testing,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  if (mac) signForNoOne(bundle);

  const done = join(root, 'out', testing ? 'test' : '.');
  mkdirSync(done, { recursive: true });
  if (testing) {
    const final = join(done, mac ? `${name}.app` : name);
    rmSync(final, { recursive: true, force: true });
    cpSync(bundle, final, { recursive: true, verbatimSymlinks: true });
    console.log(programIn(final, system));
  } else {
    const { archive, installer } = outputs(name, own.version, target);
    // What people find when they open it: one thing with the app's name.
    const disk = join(work, 'disk');
    const inDisk = join(disk, mac ? `${name}.app` : name);
    mkdirSync(disk);
    renameSync(bundle, inDisk);
    const to = join(done, archive);
    rmSync(to, { force: true });
    if (mac) {
      symlinkSync('/Applications', join(disk, 'Applications'));
      await makeDiskImage(disk, to);
    } else if (system === 'win32') {
      // The tar that comes with Windows writes zip files. Another one can come first on the PATH, and does not.
      execFileSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32/tar.exe'), ['-a', '-c', '-f', to, '-C', disk, name], { stdio: 'pipe' });
    } else execFileSync('tar', ['-czf', to, '-C', disk, name], { stdio: 'pipe' });
    console.log(to);
    if (installer) makeInstaller(inDisk, installer, done);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** Gives a Mach-O program an id made from its name and version. */
function ownId(file: string): void {
  const program = readFileSync(file);
  if (program.readUInt32LE(0) !== 0xfeedfacf) throw new Error(`${file} is not a 64-bit program`);
  for (let at = 32, left = program.readUInt32LE(16); left > 0; left--, at += program.readUInt32LE(at + 4)) {
    if (program.readUInt32LE(at) !== 0x1b) continue;
    const id = createHash('sha256').update(`app.jellymind.desktop ${own.version} ${target} ${basename(file)}`).digest().subarray(0, 16);
    id[6] = ((id[6] ?? 0) & 0x0f) | 0x50;
    id[8] = ((id[8] ?? 0) & 0x3f) | 0x80;
    id.copy(program, at + 8);
    return writeFileSync(file, program);
  }
  throw new Error(`${file} has no id`);
}

/** The icon of a macOS app, in every size it is shown in. */
function drawIcns(): string {
  const icons = join(work, 'icon.iconset');
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, end] of [[1, ''], [2, '@2x']] as const) {
      execFileSync('sips', ['-s', 'format', 'png', '-z', String(size * scale), String(size * scale), join(here, 'icon/icon.svg'), '--out', join(icons, `icon_${size}x${size}${end}.png`)], { stdio: 'ignore' });
    }
  }
  const icon = join(work, 'icon.icns');
  execFileSync('iconutil', ['-c', 'icns', icons, '-o', icon]);
  return icon;
}

/** Makes a macOS app that runs, without saying who made it. */
function signForNoOne(bundle: string): void {
  // macOS keeps the Local Network permission by the id inside each program. Electron's is the same in every app
  // made with it, so without one of its own this app can be refused without the viewer ever being asked.
  const frameworks = join(bundle, 'Contents/Frameworks');
  for (const program of [bundle, ...readdirSync(frameworks).filter((f) => f.endsWith('.app')).map((f) => join(frameworks, f))]) {
    ownId(join(program, 'Contents/MacOS', basename(program, '.app')));
  }
  // Apple's processors run nothing without at least this signature, which names no one.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
}

/**
 * While another program, such as the one that looks through new files for viruses, still has the image open, hdiutil
 * gives up with "Resource busy". That passes by itself, so only that is tried again, and the last time counts.
 */
async function makeDiskImage(folder: string, to: string): Promise<void> {
  for (let left = 4; ; left--) {
    try {
      execFileSync('hdiutil', ['create', '-volname', name, '-srcfolder', folder, '-format', 'ULMO', '-ov', to], { stdio: 'pipe' });
      return;
    } catch (e) {
      if (!left || !/Resource busy/i.test(String((e as { stderr?: Buffer }).stderr))) throw e;
      console.log(`The disk image could not be made because something was busy. Trying again, ${left} more at most`);
      await pause(15_000);
    }
  }
}

/** Windows only. Installs for one person, without an administrator. */
function makeInstaller(app: string, file: string, folder: string): void {
  const compiler = [process.env['ProgramFiles(x86)'], process.env['ProgramFiles']].map((p) => join(p ?? '', 'Inno Setup 6/ISCC.exe')).find((p) => existsSync(p));
  if (!compiler) return console.log('No installer was made, because Inno Setup 6 is not on this computer. The .zip holds the same app.');
  execFileSync(compiler, ['/Q', `/DVersion=${own.version}`, `/DApp=${app}`, `/DRuntimeMajor=${RUNTIME.major}`, `/DRuntimeMinor=${RUNTIME.minor}`, `/DRuntimeAddress=${RUNTIME.address}`, `/O${folder}`, `/F${basename(file, '.exe')}`, join(here, 'installer.iss')], { stdio: ['ignore', 'inherit', 'inherit'] });
  console.log(join(folder, file));
}
