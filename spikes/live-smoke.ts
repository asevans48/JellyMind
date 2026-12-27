/**
 * Reads from the configured Jellyfin server and reports what works. Prints counts only: no
 * titles, addresses or credentials. Run with `pnpm live:smoke`.
 */
import { loadConfig } from '@jellymind/contracts';
import { directPlayBlocker, JellyfinClient } from '@jellymind/jellyfin';

const config = loadConfig(process.env);
// Whatever the settings say, this script only reads.
const client = new JellyfinClient(
  { ...config.jellyfin, readOnly: true, allowTranscode: false, allowSignIn: false },
  { deviceId: 'jellymind-dev', deviceName: 'JellyMind dev', version: '0.0.0' },
);
const count = (values: string[]) =>
  Object.fromEntries([...Map.groupBy(values, (v) => v)].map(([k, v]) => [k, v.length] as const).toSorted((a, b) => b[1] - a[1]));

try {
  for (const w of config.warnings) console.log('warning:', w);
  console.log('server version', (await client.connect()).version);

  for (const lib of await client.libraries()) {
    const kind = lib.type === 'movies' ? 'Movie' : lib.type === 'tvshows' ? 'Episode' : undefined;
    if (!kind) {
      console.log(`\n[${lib.type ?? 'mixed'}] skipped`);
      continue;
    }
    const started = performance.now();
    const size = 500;
    const read = (startIndex: number) =>
      client.items({
        libraryId: lib.id, types: [kind], startIndex, limit: size, fields: ['MediaSources', 'Overview', 'Genres'], sortBy: 'SortName',
      });
    // One page at a time, to stay gentle on a server people are watching from.
    const page = await read(0);
    while (page.items.length < page.total) {
      const next = await read(page.items.length);
      if (next.items.length === 0) break;
      page.items.push(...next.items);
    }
    const ms = Math.round(performance.now() - started);
    const sources = page.items.flatMap((i) => i.MediaSources ?? []);
    const withPoster = page.items.filter((i) => i.ImageTags?.['Primary']);
    console.log(`\n[${lib.type}] ${page.total} ${kind} items; ${page.items.length} read in ${ms} ms`);
    console.log('  with overview', page.items.filter((i) => i.Overview).length);
    console.log('  posters', withPoster.length, 'safe to fetch', withPoster.filter((i) => client.imageUrl(i, 'Primary', 300)).length);
    console.log('  direct play', count(sources.map((s) => directPlayBlocker(s) ?? 'ok')));
    console.log('  containers', count(sources.map((s) => s.Container ?? '?')));
    const codec = (type: string) => count(sources.map((s) => s.MediaStreams?.find((m) => m.Type === type)?.Codec ?? 'none'));
    console.log('  video', codec('Video'));
    console.log('  first audio track', codec('Audio'));
    // Codecs Chromium decodes everywhere. HEVC is counted apart because it depends on the machine.
    const verdict = (s: (typeof sources)[number]) => {
      const video = s.MediaStreams?.find((m) => m.Type === 'Video')?.Codec ?? '';
      const audio = s.MediaStreams?.filter((m) => m.Type === 'Audio').map((m) => m.Codec ?? '') ?? [];
      const v = ['h264', 'vp8', 'vp9', 'av1'].includes(video) ? 'video ok' : video === 'hevc' ? 'video maybe' : 'video no';
      const a = !audio.length || audio.some((c) => ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(c)) ? 'audio ok' : 'audio no';
      return `${v}, ${a}`;
    };
    console.log('  Chromium', count(sources.map(verdict)));
    console.log('  interlaced', sources.filter((s) => s.MediaStreams?.some((m) => m.Type === 'Video' && m.IsInterlaced)).length);
    console.log('  subtitles', count(sources.flatMap((s) => s.MediaStreams ?? []).filter((m) => m.Type === 'Subtitle').map((m) => m.Codec ?? '?')));
    const rates = sources.map((s) => (s.Bitrate ?? 0) / 1e6).toSorted((a, b) => a - b);
    console.log('  Mbps median', rates[rates.length >> 1]?.toFixed(1), 'highest', rates.at(-1)?.toFixed(1));
    console.log('  genres', (await client.genres(lib.id)).length);
    console.log('  resume', (await client.resume(lib.id, [kind])).length);
    if (kind === 'Episode') console.log('  next up', (await client.nextUp(lib.id)).length);

    const poster = withPoster.map((i) => client.imageUrl(i, 'Primary', 300)).find(Boolean);
    if (poster) {
      client.assertAllowed('GET', poster);
      const r = await fetch(poster, { redirect: 'error' });
      await r.arrayBuffer();
      console.log('  poster without a token', r.status, r.headers.get('content-type'));
    }
  }

  const statuses: string[] = [];
  const stop = client.watch({ onStatus: (s) => statuses.push(s) });
  await new Promise((r) => setTimeout(r, 5000));
  stop();
  console.log('\nwebsocket statuses', statuses);
} catch (e) {
  // Library errors can carry the URL or headers, so print only the kind of failure.
  const err = e as { name?: string; code?: string; response?: { status?: number } };
  console.log('FAILED', err.name, err.code ?? '', err.response?.status ?? '');
  process.exitCode = 1;
} finally {
  console.log('\nrequests', count(client.log.map((l) => `${l.allowed ? 'sent' : 'BLOCKED'} ${l.method} ${l.detail}`)));
}
process.exit();
