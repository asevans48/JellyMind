/** Package the built-in embeddings model with Electron, then run the packaged app. */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { BUILT_IN } from '@jellymind/ai';
import { packager } from '@electron/packager';

const here = import.meta.dirname;
const ai = join(here, '../../packages/ai');
const work = mkdtempSync(join(tmpdir(), 'jellymind-package-'));
try {
  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  const runtime = realpathSync(join(ai, 'node_modules/onnxruntime-node'));
  // The package carries every system's files; only this one's are shipped.
  const mine = join(process.platform, process.arch);
  const copy = (name: string, dir: string) =>
    cpSync(realpathSync(dir), join(app, 'node_modules', name), {
      recursive: true, dereference: true,
      // On macOS the same library is there twice, under its full and its short name. The short one is loaded.
      filter: (f) => !/libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(f) && (!/napi-v\d+[\\/]/.test(f) || mine.startsWith(f.split(/napi-v\d+[\\/]/)[1] ?? '') || f.includes(sep + mine)),
    });
  copy('onnxruntime-node', runtime);
  copy('onnxruntime-common', join(runtime, '../onnxruntime-common'));
  copy('@huggingface/tokenizers', join(ai, 'node_modules/@huggingface/tokenizers'));
  for (const f of ['local.ts', 'embedder.ts', 'models.ts']) cpSync(join(ai, 'src', f), join(app, 'packages/ai/src', f));
  for (const f of ['model-app.ts', 'model-worker.ts']) cpSync(join(here, f), join(app, 'spikes/desktop', f));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'jellymind-spike', version: '0.0.0', type: 'module', main: 'spikes/desktop/model-app.ts' }));

  const electronVersion = (createRequire(import.meta.url)('electron/package.json') as { version: string }).version;
  const [out] = await packager({
    dir: app, out: join(work, 'out'), electronVersion, name: 'JellyMindSpike', prune: false, quiet: true,
    asar: { unpack: '**/*.{node,dylib,so,so.*,dll}' }, extraResource: [join(here, '../../models', BUILT_IN.name)],
  });
  const binary = process.platform === 'darwin' ? 'JellyMindSpike.app/Contents/MacOS/JellyMindSpike' : 'JellyMindSpike';
  const run = spawnSync(join(out as string, binary), { stdio: 'inherit', timeout: 40_000, env: { HOME: process.env['HOME'], TMPDIR: tmpdir() } });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
