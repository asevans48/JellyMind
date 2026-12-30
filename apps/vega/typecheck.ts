/**
 * Checks the types of the Fire TV app, which the check of the whole repository leaves out: React Native describes `fetch`,
 * timers and the like in its own way, and its types are installed only here.
 *   node apps/vega/typecheck.ts
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const compiler = join(import.meta.dirname, 'node_modules/typescript/bin/tsc');
if (!existsSync(compiler)) {
  console.error('The packages of the Fire TV app are not installed. Do that once:\n  npx -y pnpm@12.31.0 install --frozen-lockfile --dir apps/vega');
  process.exit(1);
}
process.exit(spawnSync(process.execPath, [compiler, '--noEmit', '-p', import.meta.dirname], { stdio: 'inherit' }).status ?? 1);
