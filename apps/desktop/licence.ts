import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Licence { name: string; version: string; licence: string; text: string }
/** What a package's own files say about its licence. */
export function licenceOf(dir: string): Licence {
  const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string };
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f));
  return { name: p.name, version: p.version, licence: p.license ?? 'see below', text: files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n') };
}
