/**
 * What the test app on the Fire TV talks to: the mock Jellyfin under /jf, made-up clips, and a
 * stream converted while it is sent, as the desktop app does. Prints what the app reports.
 *   node spikes/vega/host.ts            on this computer only, for the virtual device
 *   node spikes/vega/host.ts --network  for a real stick
 */
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { MockJellyfin } from '../../packages/jellyfin-mock/src/index.ts';

const PORT = 18097;
const dir = join(tmpdir(), 'jellymind-vega-clips');
const SECONDS = 60;
const picture = ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=30:d=${SECONDS}`, '-f', 'lavfi', '-i', `sine=440:d=${SECONDS}`];
const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '60'];
const aac = ['-c:a', 'aac', '-ac', '2'];
const fragments = ['-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4'];
const CLIPS: Record<string, string[]> = {
  'h264-aac.mp4': [...h264, ...aac, '-movflags', '+faststart'],
  'h264-aac.mkv': [...h264, ...aac],
  'h264-aac-front.mkv': [...h264, ...aac, '-cues_to_front', '1', '-reserve_index_space', '50k'],
  'h264-ac3.mp4': [...h264, '-c:a', 'ac3', '-movflags', '+faststart'],
  'h264-ac3.mkv': [...h264, '-c:a', 'ac3'],
  'hevc-aac.mp4': ['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', ...aac],
  'mpeg2-ac3.mkv': ['-c:v', 'mpeg2video', '-b:v', '4M', '-c:a', 'ac3'],
  'hls.m3u8': [...h264, ...aac, '-hls_time', '4', '-hls_playlist_type', 'vod'],
};
mkdirSync(dir, { recursive: true });
for (const [name, options] of Object.entries(CLIPS)) {
  if (!existsSync(join(dir, name))) execFileSync('ffmpeg', ['-v', 'error', '-y', ...picture, ...options, join(dir, name)]);
}
const mock = await new MockJellyfin().start();
const TYPES: Record<string, string> = { mp4: 'video/mp4', mkv: 'video/x-matroska', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t' };

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const name = basename(url.pathname);
  if (url.pathname !== '/report') console.log(`   asked for ${url.pathname} ${req.headers.range ?? ''}`);
  if (url.pathname === '/report') {
    let text = '';
    req.setEncoding('utf8').on('data', (d: string) => (text += d)).on('end', () => {
      console.log(text);
      res.end('{}');
    });
  } else if (url.pathname.startsWith('/jf/')) {
    void fetch(mock.url + url.pathname.slice(3) + url.search).then(async (r) => res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(await r.text()));
  } else if (name === 'live.mp4') {
    const child = spawn('ffmpeg', ['-v', 'error', '-ss', url.searchParams.get('t') ?? '0', '-i', join(dir, 'mpeg2-ac3.mkv'), ...h264, ...aac, ...fragments, 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    child.stdout.pipe(res);
    res.on('close', () => child.kill('SIGKILL'));
  } else if (existsSync(join(dir, name)) && name) {
    const { size } = statSync(join(dir, name));
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
    const start = Number(a ?? 0);
    const end = b ? Math.min(Number(b), size - 1) : size - 1;
    res.writeHead(a ? 206 : 200, {
      'Content-Type': TYPES[name.split('.').at(-1) ?? ''] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      ...(a ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    createReadStream(join(dir, name), { start, end }).pipe(res);
  } else res.writeHead(404).end();
}).listen(PORT, process.argv.includes('--network') ? '0.0.0.0' : '127.0.0.1', () => console.log('ready'));
