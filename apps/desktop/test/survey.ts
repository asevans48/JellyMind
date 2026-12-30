/**
 * How much of a library a Fire TV could play as it is, and how much Jellyfin would have to convert. Reads only.
 *   scripts/with-env.sh node apps/desktop/test/survey.ts
 * Prints counts only: never a title, path, file name, id or address. An estimate: Jellyfin is not asked about any file.
 */
import { loadConfig, type JellyfinConfig } from '@jellymind/contracts';
import { conversionBlocker, estimateWork, FIRE_TV, JellyfinClient } from '@jellymind/jellyfin';

const PAGE = 500;
const LINES = { 'as-is': 'play as they are', repackaged: 'repackaged', 'sound-converted': 'sound converted', converted: 'fully converted', unknown: 'not examined by Jellyfin, or not a local file' } as const;
const add = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
/** A format's name comes from the server, so nothing but a plain word is shown. */
const word = (codec: string | null | undefined) => (codec && /^[a-z0-9_]{1,20}$/i.test(codec) ? codec.toLowerCase() : 'other');

export async function survey(config: JellyfinConfig): Promise<{ lines: string[]; onlyReads: boolean }> {
  // Whatever the settings say, this can only read.
  const client = new JellyfinClient({ ...config, readOnly: true, allowTranscode: false, allowSignIn: false }, { deviceId: 'jellymind-survey', deviceName: 'JellyMind survey', version: '0' });
  await client.connect();
  const seen = new Set<string>();
  const lines: string[] = [];
  const kinds = [{ name: 'Movies', type: 'Movie' }, { name: 'Episodes', type: 'Episode' }] as const;
  const libraries = (await client.libraries()).filter((l) => l.type !== 'boxsets');
  let [requests, writes] = [0, 0];
  // The log keeps only the latest, so it is emptied into the counts along the way.
  const count = () => {
    for (const r of client.log.splice(0)) {
      requests++;
      if (r.method !== 'GET' || !r.allowed) writes++;
    }
  };
  for (const { name, type } of kinds) {
    const [works, formats] = [new Map<string, number>(), new Map<string, number>()];
    let [titles, files] = [0, 0];
    for (const l of libraries) {
      for (let startIndex = 0; ; startIndex += PAGE) {
        const { items } = await client.items({ libraryId: l.id, types: [type], startIndex, limit: PAGE, fields: ['MediaSources'], sortBy: 'SortName', userData: false });
        count();
        for (const item of items) {
          if (!item.Id || seen.has(item.Id) || !item.MediaSources?.length) continue;
          seen.add(item.Id);
          titles++;
          for (const source of item.MediaSources) {
            files++;
            add(works, (conversionBlocker(source) ? undefined : estimateWork(source, FIRE_TV)) ?? 'unknown');
            add(formats, word(source.MediaStreams?.find((s) => s.Type === 'Video')?.Codec));
          }
        }
        if (items.length < PAGE) break;
      }
    }
    lines.push(`${name}: ${files} files of ${titles} titles`);
    for (const [work, text] of Object.entries(LINES)) lines.push(`  ${String(works.get(work) ?? 0).padStart(6)} ${text}`);
    lines.push(`  by video format: ${[...formats].toSorted((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(', ') || 'none'}`);
  }
  count();
  lines.push(writes ? `NOT ONLY READS: ${writes} of ${requests} requests were something else` : `${requests} requests, all GET`);
  return { lines, onlyReads: writes === 0 };
}

if (import.meta.main) {
  try {
    const { lines, onlyReads } = await survey(loadConfig(process.env).jellyfin);
    console.log(lines.join('\n'));
    process.exitCode = onlyReads ? 0 : 1;
  } catch (e) {
    // The message could hold an address.
    console.log(`FAIL  ${(e as Error).name}${/status code (\d{3})/.exec((e as Error).message)?.[0].replace('status code', ', status') ?? ''}`);
    process.exitCode = 1;
  }
}
