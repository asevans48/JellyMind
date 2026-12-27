/** Builds the window, the preload script and the main process into dist/. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { build, type InlineConfig } from 'vite';

const root = import.meta.dirname;
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

/** Compiled code, which cannot be bundled. */
const NATIVE = ['@duckdb/node-api', 'onnxruntime-node'];

const node = (entry: string, file: string, format: 'es' | 'cjs'): InlineConfig => ({
  configFile: false, root, logLevel: 'warn',
  build: {
    ssr: true, outDir: dist, emptyOutDir: false, minify: false, target: 'node24',
    rollupOptions: { input: join(root, entry), external: ['electron', ...NATIVE], output: { format, entryFileNames: file, codeSplitting: false } },
  },
  // Everything else is bundled, so these are all the packaged app needs in node_modules.
  ssr: { noExternal: true, external: NATIVE },
});
await Promise.all([
  build({ configFile: false, root: join(root, 'src/renderer'), base: '/', logLevel: 'warn', build: { outDir: join(dist, 'renderer'), emptyOutDir: false, target: 'chrome140', assetsInlineLimit: 0 } }),
  build(node('src/preload.ts', 'preload.cjs', 'cjs')),
  build(node('src/main/main.ts', 'main.js', 'es')),
  build(node('src/worker/worker.ts', 'worker.js', 'es')),
]);
console.log('built apps/desktop/dist');
