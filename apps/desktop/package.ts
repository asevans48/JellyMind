/**
 * Packages the built app, with the models and ffmpeg inside, for the system it runs on.
 *   node apps/desktop/package.ts [--test]
 * `--test` leaves out the disk image and keeps the switch that lets the end-to-end checks drive the app.
 *
 * It is not signed with a developer account, so macOS asks before opening a downloaded copy.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses';
import { packager } from '@electron/packager';
import { BUILT_IN, SPEECH_BUILT_IN } from '@jellymind/ai';
import { ftsExtensionIn } from '@jellymind/store-duckdb';
import { licenceOf, type Licence } from './licence.ts';

const here = import.meta.dirname;
const root = join(here, '../..');
const testing = process.argv.includes('--test');
if (process.platform !== 'darwin') throw new Error('Only macOS has been set up so far');
const own = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string; productName: string };
const target = `${process.platform}-${process.arch}`;
const name = own.productName;

const work = mkdtempSync(join(tmpdir(), 'jellymind-package-'));
try {
  // What the app needs beside its code. Named one by one, so nothing else in these folders can slip in.
  const resources = join(work, 'resources');
  const vendor = join(root, 'vendor');
  const extension = dirname(ftsExtensionIn(vendor));
  const ffmpeg = join(vendor, `ffmpeg-${target}`);
  const models = [BUILT_IN.name, SPEECH_BUILT_IN.name].map((m) => join(root, 'models', m));
  for (const [folder, from] of [...models.map((m) => ['models', m]), ['vendor', extension], ['vendor', ffmpeg]] as [string, string][]) {
    if (!existsSync(from)) throw new Error(`${from} is missing. Run: pnpm model && scripts/build-ffmpeg.sh`);
    cpSync(from, join(resources, folder, basename(from)), { recursive: true });
  }

  // pnpm's node_modules is made of links, so the compiled packages are copied into a plain tree.
  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  cpSync(join(here, 'dist'), join(app, 'dist'), { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'jellymind', productName: name, version: own.version, type: 'module', main: 'dist/main.js' }));
  const packages = JSON.parse(readFileSync(join(here, 'dist/packages.json'), 'utf8')) as Licence[];
  rmSync(join(app, 'dist/packages.json'));
  const mine = join(process.platform, process.arch);
  const copy = (pkg: string, from: string): string => {
    const dir = realpathSync(join(from, 'node_modules', pkg));
    cpSync(dir, join(app, 'node_modules', pkg), {
      recursive: true, dereference: true,
      // onnxruntime carries every system's files, and on macOS the same library twice. Its short name is loaded.
      filter: (f) => !f.slice(dir.length).includes('node_modules') && !/libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(f) &&
        (!/napi-v\d+[\\/]/.test(f) || mine.startsWith(f.split(/napi-v\d+[\\/]/)[1] ?? '') || f.includes(sep + mine)),
    });
    packages.push(licenceOf(dir));
    return dir.slice(0, dir.lastIndexOf(`${sep}node_modules${sep}`));
  };
  const bindings = copy('@duckdb/node-bindings', copy('@duckdb/node-api', here));
  copy(`@duckdb/node-bindings-${target}`, bindings);
  copy('onnxruntime-common', copy('onnxruntime-node', here));

  const licences = join(resources, 'licences');
  cpSync(join(here, 'licences'), licences, { recursive: true });
  cpSync(join(ffmpeg, 'COPYING.LGPLv2.1'), join(licences, 'ffmpeg-LGPL-2.1.txt'));
  writeFileSync(join(licences, 'licences.txt'), [
    `${name} ${own.version} includes the software below.`,
    `Search model\n${readFileSync(join(models[0] as string, 'Notice.txt'), 'utf8').trim()}\nThe terms and the use restrictions that come with them are in gemma-terms.txt and gemma-prohibited-use.txt beside this file.`,
    `Speech model\n${SPEECH_BUILT_IN.name} by Useful Sensors, MIT licence. https://huggingface.co/${SPEECH_BUILT_IN.repository}`,
    `ffmpeg\n${readFileSync(join(ffmpeg, 'README.txt'), 'utf8').trim()}\nThe licence is in ffmpeg-LGPL-2.1.txt beside this file.`,
    'Electron and Chromium\nTheir licences are in electron.txt and chromium.html beside this file.',
    ...packages.toSorted((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name} ${p.version} (${p.licence})\n${p.text}`),
  ].join(`\n\n${'-'.repeat(72)}\n\n`));

  const icons = join(work, 'icon.iconset');
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [scale, end] of [[1, ''], [2, '@2x']] as const) {
      execFileSync('sips', ['-s', 'format', 'png', '-z', String(size * scale), String(size * scale), join(here, 'icon/icon.svg'), '--out', join(icons, `icon_${size}x${size}${end}.png`)], { stdio: 'ignore' });
    }
  }
  execFileSync('iconutil', ['-c', 'icns', icons, '-o', join(work, 'icon.icns')]);

  const electronVersion = (createRequire(import.meta.url)('electron/package.json') as { version: string }).version;
  const [out] = await packager({
    dir: app, out: join(work, 'out'), electronVersion, name, prune: false, quiet: true, appVersion: own.version,
    asar: { unpack: '**/*.{node,dylib}' }, extraResource: readdirSync(resources).map((r) => join(resources, r)),
    icon: join(work, 'icon.icns'), appBundleId: 'app.jellymind.desktop', appCategoryType: 'public.app-category.entertainment',
    extendInfo: {
      NSMicrophoneUsageDescription: 'JellyMind listens while you hold the microphone button, and writes down what you said on this computer.',
      NSLocalNetworkUsageDescription: 'JellyMind connects to your Jellyfin server.',
      // Home servers mostly speak plain HTTP.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
    },
  }) as [string];
  const bundle = join(out, `${name}.app`);
  const inside = join(bundle, 'Contents/Resources/licences');
  cpSync(join(out, 'LICENSE'), join(inside, 'electron.txt'));
  cpSync(join(out, 'LICENSES.chromium.html'), join(inside, 'chromium.html'));

  await flipFuses(bundle, {
    version: FuseVersion.V1,
    // The app cannot be used to run other code with its permissions, such as the microphone.
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: testing,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  // macOS keeps the Local Network permission by the id inside each program. Electron's is the same in every app
  // made with it, so without one of its own this app can be refused without the viewer ever being asked.
  const frameworks = join(bundle, 'Contents/Frameworks');
  for (const program of [bundle, ...readdirSync(frameworks).filter((f) => f.endsWith('.app')).map((f) => join(frameworks, f))]) {
    ownId(join(program, 'Contents/MacOS', basename(program, '.app')));
  }
  // Apple's processors run nothing without at least this signature, which names no one.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });

  const done = join(root, 'out', testing ? 'test' : '.');
  mkdirSync(done, { recursive: true });
  const final = join(done, `${name}.app`);
  rmSync(final, { recursive: true, force: true });
  if (testing) {
    cpSync(bundle, final, { recursive: true, verbatimSymlinks: true });
    console.log(final);
  } else {
    const disk = join(work, 'disk');
    mkdirSync(disk);
    renameSync(bundle, join(disk, `${name}.app`));
    symlinkSync('/Applications', join(disk, 'Applications'));
    const image = join(done, `${name}-${own.version}-${target}.dmg`);
    execFileSync('hdiutil', ['create', '-volname', name, '-srcfolder', disk, '-format', 'ULMO', '-ov', image], { stdio: 'pipe' });
    console.log(image);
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
