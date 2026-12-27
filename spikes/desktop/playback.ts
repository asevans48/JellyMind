/**
 * Can Electron play this library without the server converting anything? The original file is
 * read from the server and, where Chromium cannot decode it, converted on this machine by ffmpeg.
 * Also checks that the window's own requests pass the read-only guard, against the mock only.
 *
 * Run: scripts/with-env.sh node_modules/.bin/electron spikes/desktop/playback.ts
 * Prints codecs and timings, never titles, addresses or credentials.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { app, BrowserWindow, session } from 'electron';
import { loadConfig, type JellyfinConfig } from '@jellymind/contracts';
import { directPlayBlocker, JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';

const FFMPEG = process.env['FFMPEG'] ?? 'ffmpeg';
const identity = { deviceId: 'jellymind-dev', deviceName: 'JellyMind dev', version: '0.0.0' };
const readOnly = (c: JellyfinConfig) =>
  new JellyfinClient({ ...c, readOnly: true, allowTranscode: false, allowSignIn: false }, identity);

interface Source { url: string; video: string; audio: string; interlaced: boolean; seconds: number }

const converters = new Set<ChildProcess>();
/**
 * Loopback server. /src/<key> streams the original with the credential added here, so ffmpeg's
 * command line never holds it. /play/<key>?t= is the converted stream the window plays.
 */
async function startMediaServer(client: JellyfinClient, sources: Map<string, Source>) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, kind, key = ''] = url.pathname.split('/');
    const source = sources.get(key);
    if (!source) return void res.writeHead(404).end();
    if (kind === 'src') void original(source, req.headers.range, res);
    else convert(source, `${base}/src/${key}`, Number(url.searchParams.get('t') ?? 0), res);
  });
  const original = async (source: Source, range: string | undefined, res: ServerResponse) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      client.assertAllowed('GET', source.url);
      const r = await fetch(source.url, {
        redirect: 'error', signal: gone.signal,
        headers: { Authorization: client.authorizationHeader, ...(range ? { Range: range } : {}) },
      });
      const keep = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
      res.writeHead(r.status, Object.fromEntries(keep.flatMap((h) => (r.headers.get(h) ? [[h, r.headers.get(h)!]] : []))));
      if (r.body) Readable.fromWeb(r.body as never).on('error', () => res.destroy()).pipe(res);
    } catch {
      res.destroy();
    }
  };
  const convert = (source: Source, input: string, at: number, res: ServerResponse) => {
    const copyVideo = source.video === 'h264';
    const ff = spawn(FFMPEG, [
      '-v', 'error', '-ss', String(at), '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
      ...(copyVideo ? ['-c:v', 'copy'] : [
        ...(source.interlaced ? ['-vf', 'bwdif=mode=send_frame'] : []),
        '-c:v', 'h264_videotoolbox', '-b:v', '5M', '-pix_fmt', 'yuv420p',
      ]),
      '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000', '-f', 'mp4', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    converters.add(ff);
    ff.on('exit', () => converters.delete(ff));
    ff.on('error', () => res.destroy());
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    // Piping applies back-pressure, so ffmpeg only runs as far ahead as the player buffers.
    ff.stdout.pipe(res);
    res.on('close', () => ff.kill('SIGKILL'));
  };
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return base;
}

/** Every request the window makes to the Jellyfin server passes the guard, or is cancelled. */
function guard(partition: string, client: JellyfinClient) {
  const { webRequest } = session.fromPartition(partition);
  const urls = [`${client.baseUrl}/*`];
  webRequest.onBeforeRequest({ urls }, ({ method, url }, done) => {
    try {
      client.assertAllowed(method, url);
      done({});
    } catch {
      done({ cancel: true });
    }
  });
  webRequest.onBeforeSendHeaders({ urls }, ({ requestHeaders }, done) =>
    done({ requestHeaders: { ...requestHeaders, Authorization: client.authorizationHeader } }));
}

const openWindow = async (partition: string) => {
  const w = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true, backgroundThrottling: false } });
  w.webContents.setAudioMuted(true);
  await w.loadURL('data:text/html,<video></video>');
  return w;
};

/** Play for a few seconds and report what the decoder really did. */
const play = (w: BrowserWindow, src: string) =>
  w.webContents.executeJavaScript(`(async () => {
    const v = document.querySelector('video');
    const began = performance.now();
    const outcome = await new Promise((done) => {
      v.onerror = () => done('error: ' + v.error.message.slice(0, 60));
      v.onplaying = () => done('playing');
      setTimeout(() => done('timeout'), 12000);
      v.src = ${JSON.stringify(src)};
      v.play().catch(() => {});
    });
    const start = Math.round(performance.now() - began);
    const from = v.currentTime;
    if (outcome === 'playing') await new Promise((r) => setTimeout(r, 2500));
    const q = v.getVideoPlaybackQuality();
    const out = { outcome, start, advanced: +(v.currentTime - from).toFixed(1), size: v.videoWidth + 'x' + v.videoHeight,
      frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, audioBytes: v.webkitAudioDecodedByteCount };
    v.onerror = v.onplaying = null;
    v.removeAttribute('src'); v.load();
    return out;
  })()`) as Promise<Record<string, unknown>>;

async function guardSpike() {
  const mock = await new MockJellyfin().start();
  await assertMock(mock.url);
  const client = readOnly({ url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false, allowSignIn: false });
  await client.connect();
  guard('guard', client);
  const w = await openWindow('guard');
  const before = mock.requests.length;
  const ask = (path: string, method: string) =>
    w.webContents.executeJavaScript(
      `fetch(${JSON.stringify(mock.url + path)}, { method: '${method}', mode: 'no-cors' }).then(() => 'sent', () => 'blocked')`,
    ) as Promise<string>;
  console.log('guard: allowed read', await ask('/System/Info/Public', 'GET'));
  console.log('guard: write', await ask('/Sessions/Playing', 'POST'), '| unlisted read', await ask('/System/Configuration', 'GET'));
  console.log('guard: requests that reached the mock', mock.requests.slice(before).map((r) => r.route));
  w.destroy();
  await mock.stop();
}

async function playbackSpike() {
  const client = readOnly(loadConfig(process.env).jellyfin);
  await client.connect();
  guard('player', client);
  const sources = new Map<string, Source>();
  const wanted = new Map<string, string>();
  for (const lib of await client.libraries()) {
    const kind = lib.type === 'movies' ? 'Movie' : lib.type === 'tvshows' ? 'Episode' : undefined;
    if (!kind) continue;
    for (let startIndex = 0; ; startIndex += 500) {
      const page = await client.items({ libraryId: lib.id, types: [kind], startIndex, limit: 500, fields: ['MediaSources'], sortBy: 'SortName' });
      for (const item of page.items) {
        const s = item.MediaSources?.[0];
        const video = s?.MediaStreams?.find((m) => m.Type === 'Video');
        const audio = s?.MediaStreams?.find((m) => m.Type === 'Audio');
        if (!item.Id || !s?.Id || !video?.Codec || !audio?.Codec || directPlayBlocker(s)) continue;
        const label = `${video.Codec}${video.IsInterlaced ? ' interlaced' : ''} + ${audio.Codec} in ${s.Container}`;
        if (wanted.has(label)) continue;
        const key = randomBytes(16).toString('hex');
        wanted.set(label, key);
        sources.set(key, {
          url: client.directPlayUrl(item.Id, s.Id), video: video.Codec, audio: audio.Codec,
          interlaced: video.IsInterlaced === true, seconds: (s.RunTimeTicks ?? 0) / 1e7,
        });
      }
      if (startIndex + page.items.length >= page.total || !page.items.length) break;
    }
  }
  const base = await startMediaServer(client, sources);
  const w = await openWindow('player');
  const cases = [...wanted].filter(([l]) => /^(mpeg2video|h264|hevc|vc1)/.test(l));
  const pick = ['mpeg2video + ac3', 'mpeg2video interlaced + ac3', 'vc1', 'h264 + ac3', 'h264 + aac', 'hevc + aac']
    .flatMap((p) => cases.find(([l]) => l.startsWith(p)) ?? []) as string[];
  for (let i = 0; i < pick.length; i += 2) {
    const label = pick[i]!;
    const key = pick[i + 1]!;
    const s = sources.get(key)!;
    console.log(`\n${label}`);
    console.log('  original in <video>', JSON.stringify(await play(w, s.url)));
    if (s.video === 'h264' && s.audio === 'aac') continue;
    console.log('  converted here     ', JSON.stringify(await play(w, `${base}/play/${key}`)));
    console.log('  converted, midway  ', JSON.stringify(await play(w, `${base}/play/${key}?t=${Math.floor(s.seconds / 2)}`)));
  }
  w.destroy();
  const blocked = client.log.filter((l) => !l.allowed);
  console.log('\nlive server: requests', client.log.length, 'methods', [...new Set(client.log.map((l) => l.method))], 'blocked', blocked.length);
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.on('window-all-closed', () => {});
// Not awaited at the top level: Electron is only ready once this module has finished loading.
void app.whenReady().then(async () => {
  try {
    await guardSpike();
    await playbackSpike();
  } catch (e) {
    const err = e as { name?: string; code?: string; stack?: string };
    console.log('FAILED', err.name, err.code ?? '', err.stack?.split('\n').filter((l) => l.includes('/spikes/')).join('\n'));
  } finally {
    for (const c of converters) c.kill('SIGKILL');
    app.exit();
  }
});
