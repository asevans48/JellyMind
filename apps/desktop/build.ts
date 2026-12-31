/** Builds the window, the preload script and the main process into dist/. */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type InlineConfig, type Plugin } from 'vite';
import { licenceOf } from './licence.ts';

const root = import.meta.dirname;
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

/** Compiled code, which cannot be bundled. */
const NATIVE = ['@duckdb/node-api', 'onnxruntime-node'];

/** Other people's packages that ended up in the bundles. Their licences ship with the app. */
const used = new Set<string>();
const collect: Plugin = {
  name: 'licences',
  generateBundle(_, bundle) {
    const files = Object.values(bundle).flatMap((b) => (b.type === 'chunk' ? b.moduleIds : b.originalFileNames.map((f) => join(root, 'src/renderer', f))));
    for (const f of files) {
      // Windows has the other slash in some of them.
      const dir = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f.replaceAll('\\', '/'))?.[1];
      if (dir) used.add(dir);
    }
  },
};

const node = (entry: string, file: string, format: 'es' | 'cjs'): InlineConfig => ({
  configFile: false, root, logLevel: 'warn', plugins: [collect],
  build: {
    ssr: true, outDir: dist, emptyOutDir: false, minify: false, target: 'node24',
    rollupOptions: { input: join(root, entry), external: ['electron', ...NATIVE], output: { format, entryFileNames: file, codeSplitting: false } },
  },
  // Everything else is bundled, so these are all the packaged app needs in node_modules.
  ssr: { noExternal: true, external: NATIVE },
});
await Promise.all([
  build({ configFile: false, root: join(root, 'src/renderer'), base: '/', logLevel: 'warn', plugins: [collect], build: { outDir: join(dist, 'renderer'), emptyOutDir: false, target: 'chrome140', assetsInlineLimit: 0 } }),
  build(node('src/preload.ts', 'preload.cjs', 'cjs')),
  build(node('src/main/main.ts', 'main.js', 'es')),
  build(node('src/worker/worker.ts', 'worker.js', 'es')),
]);
writeFileSync(join(dist, 'packages.json'), JSON.stringify([...used].map(licenceOf)));
console.log('built apps/desktop/dist');
