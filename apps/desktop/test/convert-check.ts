/**
 * Lets Jellyfin convert the beginning of one title for a Fire TV, and stops it again.
 *   scripts/with-env.sh node apps/desktop/test/convert-check.ts --may-start-a-conversion [--episode]
 * `--episode` picks among episodes only.
 * Prints yes or no, times and Jellyfin's reason codes: never a title, path, id or address.
 */
import { loadConfig, type JellyfinConfig } from '@jellymind/contracts';
import { estimateWork, FIRE_TV, JellyfinClient, PlaybackRefused, type PlaybackPlan } from '@jellymind/jellyfin';

export const FLAG = '--may-start-a-conversion';
const REFUSAL = `Not started. This check asks the Jellyfin server in the settings to convert the beginning of one movie or episode, picked by
its format. For some seconds that puts load on the server. It writes temporary video files to its transcode folder, which
it deletes when the check stops the conversion, and a log file to its log folder. The library is only read.
If the owner of that server agrees, run it again with ${FLAG}`;
const PAGE = 200;

type Kind = 'Movie' | 'Episode';
/** Finds the first file that needs its picture converted. */
async function pick(client: JellyfinClient, types: Kind[]): Promise<string | undefined> {
  for (const l of await client.libraries()) {
    if (l.type === 'boxsets') continue;
    for (let startIndex = 0; ; startIndex += PAGE) {
      const { items } = await client.items({ libraryId: l.id, types, startIndex, limit: PAGE, fields: ['MediaSources'], sortBy: 'SortName', userData: false });
      for (const { Id, MediaSources } of items) {
        const source = MediaSources?.[0];
        if (Id && source?.Id && client.approvals.convertible(Id, source.Id) && estimateWork(source, FIRE_TV) === 'converted') return Id;
      }
      if (items.length < PAGE) break;
    }
  }
  return undefined;
}

export async function convertCheck(config: JellyfinConfig, say: (line: string) => void, types: Kind[] = ['Movie', 'Episode']): Promise<boolean> {
  const client = new JellyfinClient({ ...config, readOnly: true, allowTranscode: true, allowSignIn: false }, { deviceId: 'jellymind-convert-check', deviceName: 'JellyMind conversion check', version: '0' });
  let good = true;
  let plan: PlaybackPlan | undefined;
  /** Says only the kind of a failure: other messages could hold an address. */
  const step = async <T>(name: string, run: () => Promise<[string, T]>): Promise<T | undefined> => {
    try {
      const [text, value] = await run();
      say(`yes  ${name}${text ? `: ${text}` : ''}`);
      return value;
    } catch (e) {
      good = false;
      const { name: kind, message } = e as Error;
      const known = e instanceof PlaybackRefused || /^(Jellyfin answered \d{3}|the check: [a-z ]+)$/.test(message);
      say(`no   ${name} (${known ? message : kind})`);
      return undefined;
    }
  };
  const fail = (why: string) => new Error(`the check: ${why}`);
  const text = (d: Uint8Array) => new TextDecoder().decode(d);
  /** The first address in a playlist, which is relative to the playlist's own. */
  const first = (list: string, at: string) => {
    const line = list.startsWith('#EXTM3U') ? list.split('\n').find((l) => l.trim() && !l.startsWith('#')) : undefined;
    if (!line) throw fail('not a playlist');
    return new URL(line.trim(), at).href;
  };

  const id = await step('a file that needs full conversion', async () => {
    await client.connect();
    const found = await pick(client, types);
    if (!found) throw fail('none found');
    return ['', found];
  });
  if (!id) return false;
  try {
    let from = performance.now();
    const ms = () => `${Math.round(performance.now() - from)} ms`;
    plan = await step('Jellyfin says how to play it', async () => {
      const p = await client.playback(id, FIRE_TV);
      return [`${p.work}, answered in ${ms()}, reasons ${p.kind === 'stream' ? p.reasons.filter((r) => /^[A-Za-z]+$/.test(r)).join(', ') || 'none' : 'none'}`, p];
    });
    if (!plan) return false;
    const { url, kind } = plan;
    if (kind !== 'stream') throw fail('no conversion offered');
    from = performance.now();
    const piece = await step('playlists', async () => {
      const main = first(text((await client.readStream(url)).data), url);
      return [`both in ${ms()}`, first(text((await client.readStream(main)).data), main)];
    });
    if (!piece) return false;
    from = performance.now();
    await step('first piece of video', async () => {
      const { data } = await client.readStream(piece);
      // Every packet of this kind of video starts with 0x47.
      if (data.length < 188 || data[0] !== 0x47) throw fail('not video');
      return [`${Math.round(data.length / 1024)} KB in ${ms()}`, undefined];
    });
  } catch {
    good = false;
    say('no   the stream is a conversion');
  } finally {
    const session = plan?.kind === 'stream' ? plan.playSessionId : undefined;
    if (session) {
      await step('Jellyfin accepted the request to stop', async () => {
        await client.stopConversion(session);
        // There is no way to look that JellyMind may use. Asking for a piece again would start it again.
        return ['it does not say when the conversion has ended', undefined];
      });
    }
  }
  return good;
}

if (import.meta.main) {
  if (!process.argv.includes(FLAG)) {
    console.log(REFUSAL);
    process.exitCode = 2;
  } else {
    try {
      process.exitCode = (await convertCheck(loadConfig(process.env).jellyfin, (line) => console.log(line), process.argv.includes('--episode') ? ['Episode'] : undefined)) ? 0 : 1;
    } catch (e) {
      console.log(`FAIL  ${(e as Error).name}`);
      process.exitCode = 1;
    }
  }
}
