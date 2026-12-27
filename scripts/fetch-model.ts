/**
 * Fetches the built-in models for search and speech into models/ when building. The app itself never downloads
 * them: it ships with these files. Each is pinned to a revision and checked against its checksum.
 *   node scripts/fetch-model.ts [name]
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BUILT_IN, LOCAL_MODELS, SPEECH_BUILT_IN, SPEECH_MODELS } from '../packages/ai/src/models.ts';

interface Pinned { name: string; repository: string; revision: string; licence: string; notice?: string; files: Record<string, string> }
const models: Record<string, Pinned> = { ...LOCAL_MODELS, ...SPEECH_MODELS };
const sum = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

for (const wanted of process.argv[2] ? [process.argv[2]] : [BUILT_IN.name, SPEECH_BUILT_IN.name]) {
  const model = models[wanted];
  if (!model) throw new Error(`Unknown model. Choose from: ${Object.keys(models).join(', ')}`);
  const folder = join(import.meta.dirname, '../models', model.name);

  await Promise.all(Object.entries(model.files).map(async ([file, expected]) => {
    const path = join(folder, file);
    const have = await readFile(path).catch(() => undefined);
    if (have && sum(have) === expected) return;
    const r = await fetch(`https://huggingface.co/${model.repository}/resolve/${model.revision}/${file}`);
    if (!r.ok) throw new Error(`${file}: the download answered ${r.status}`);
    const data = new Uint8Array(await r.arrayBuffer());
    if (sum(data) !== expected) throw new Error(`${file}: the checksum does not match, so it was not kept`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.part`, data);
    await rename(`${path}.part`, path);
  }));
  if (model.notice) await writeFile(join(folder, 'Notice.txt'), `${model.notice}\n`);
  console.log(`${model.name} is in models/ (${model.licence})`);
}
