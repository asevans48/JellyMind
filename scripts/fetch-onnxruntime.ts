/**
 * Puts the last version of ONNX Runtime that has files for Macs with an Intel processor into vendor/ when building.
 * The version all other systems use has none, and without it neither search by meaning nor speech would work there.
 * Pinned, and checked against the checksums npm publishes. Does nothing on other systems.
 *   node scripts/fetch-onnxruntime.ts [system to fetch it for, such as darwin-x64]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTEL_ONNXRUNTIME, INTEL_ONNXRUNTIME_FOLDER } from '../apps/desktop/shipping.ts';

const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
const vendor = join(import.meta.dirname, '../vendor');
const folder = join(vendor, INTEL_ONNXRUNTIME_FOLDER);
if (target === 'darwin-x64' && !existsSync(folder)) {
  mkdirSync(vendor, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'jellymind-onnxruntime-'));
  // Beside its final place, so that a stopped run leaves nothing that looks complete.
  const part = `${folder}.part`;
  rmSync(part, { recursive: true, force: true });
  try {
    for (const { name, version, sha512 } of INTEL_ONNXRUNTIME) {
      const r = await fetch(`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`);
      if (!r.ok) throw new Error(`${name}: the download answered ${r.status}`);
      const data = new Uint8Array(await r.arrayBuffer());
      if (createHash('sha512').update(data).digest('base64') !== sha512) throw new Error(`${name}: the checksum does not match, so it was not kept`);
      writeFileSync(join(work, `${name}.tgz`), data);
      mkdirSync(join(work, name));
      execFileSync('tar', ['-xzf', join(work, `${name}.tgz`), '-C', join(work, name)]);
      cpSync(join(work, name, 'package'), join(part, 'node_modules', name), {
        recursive: true, filter: (f) => !/[\\/]napi-v\d+[\\/](?!darwin(?:$|[\\/](?:$|x64)))/.test(f),
      });
    }
    renameSync(part, folder);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(part, { recursive: true, force: true });
  }
}
if (target === 'darwin-x64') console.log('ONNX Runtime for Macs with an Intel processor is in vendor/');
