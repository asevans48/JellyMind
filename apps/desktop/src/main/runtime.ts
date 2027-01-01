import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RUNTIME } from '../../shipping.ts';

export interface Windows { has(file: string): boolean; /** The version the runtime's own installer wrote down, such as "v14.44.35211.00". */ version(): string | undefined }
/** The Windows in the folder `root`. */
export const windowsIn = (root: string): Windows => ({
  has: (file) => existsSync(join(root, 'System32', file)),
  version: () => {
    for (const key of RUNTIME.keys) {
      const said = spawnSync('reg', ['query', `HKLM\\${key}`, '/v', 'Version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).stdout;
      const version = /REG_SZ\s+(\S+)/.exec(said ?? '')?.[1];
      if (version) return version;
    }
    return undefined;
  },
});

/** Whether `version` is what the compiled files were made for, or later. */
const recent = (version: string): boolean => {
  const [major = 0, minor = 0] = version.replace(/^v/i, '').split('.').map(Number);
  return major > RUNTIME.major || (major === RUNTIME.major && minor >= RUNTIME.minor);
};

/**
 * What to install when the index cannot start because Windows lacks Microsoft's C++ runtime, which ONNX Runtime needs to load.
 * Undefined when that is not the cause. A runtime that did not come from its installer has no version, and is believed.
 */
export function missingRuntime(platform: NodeJS.Platform = process.platform, windows: Windows = windowsIn(process.env['SystemRoot'] ?? 'C:\\Windows')): string | undefined {
  if (platform !== 'win32') return undefined;
  const missing = RUNTIME.files.some((f) => !windows.has(f));
  const version = missing ? undefined : windows.version();
  if (!missing && (!version || recent(version))) return undefined;
  return `Search by meaning, recommendations and speech need ${missing ? '' : 'a newer version of '}Microsoft's Visual C++ runtime${missing ? ', which is not on this computer' : ''}. Install it from ${RUNTIME.address} and start JellyMind again`;
}
