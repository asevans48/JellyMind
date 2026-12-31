/**
 * Packages the app for this system and drives it, instead of the one that was built.
 *   node apps/desktop/test/packaged.ts [what e2e.ts takes]
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../../..');
const node = (args: string[], options: object) => execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8', ...options });
const program = node(['apps/desktop/package.ts', '--test'], { stdio: ['ignore', 'pipe', 'inherit'] }).trim().split(/\r?\n/).at(-1) ?? '';
console.log(program);
node(['apps/desktop/test/e2e.ts', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, JELLYMIND_TEST_APP: program } });
