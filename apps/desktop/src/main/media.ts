import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CueReader, type Cue } from '@jellymind/app-logic';
import type { JellyfinClient } from '@jellymind/jellyfin';

export interface MediaFile {
  url: string;
  video: string;
  interlaced: boolean;
  height: number;
  /** Codecs of the subtitle tracks inside the file, in order. */
  subtitles: string[];
}

/** How a conversion went, to find out why a video did not play. */
export interface Conversion { from: number; started: number; bytes: number; ended?: string; /** The last ffmpeg said. */ said: string }

const MB = 1024 * 1024;
const PICTURE_SUBTITLES = /dvd|dvb|pgs|xsub|vobsub/i;

/** The encoder that each system brings. Only the macOS one has been tried on real hardware so far. */
const ENCODER: Partial<Record<NodeJS.Platform, string[]>> = {
  // Without the second part it gives up where the hardware is missing or busy, as on a virtual Mac.
  darwin: ['-c:v', 'h264_videotoolbox', '-allow_sw', '1'],
  win32: ['-c:v', 'h264_mf'],
};
const SOFTWARE = ['-c:v', 'libx264', '-preset', 'veryfast'];

export function ffmpegArguments(file: MediaFile, input: string, at: number, audio: number, subtitle: number | undefined): string[] {
  const codec = subtitle === undefined ? '' : (file.subtitles[subtitle] ?? '');
  const picture = PICTURE_SUBTITLES.test(codec);
  // Copying can only start at a keyframe, which would put sound and subtitles out of step after a seek.
  const copy = file.video === 'h264' && at === 0 && !picture;
  const clean = file.interlaced ? 'bwdif=mode=send_frame' : 'null';
  const video = copy
    ? ['-map', '0:v:0', '-c:v', 'copy']
    : [
        ...(picture
          ? ['-filter_complex', `[0:v:0]${clean}[v];[v][0:s:${subtitle}]overlay=(W-w)/2:H-h:eof_action=pass[out]`, '-map', '[out]']
          : ['-map', '0:v:0', '-vf', clean]),
        ...(ENCODER[process.platform] ?? SOFTWARE),
        '-b:v', file.height > 720 ? '12M' : '5M', '-pix_fmt', 'yuv420p',
      ];
  return [
    '-v', 'error', '-nostdin', '-ss', at.toFixed(3), '-i', input, ...video,
    '-map', `0:a:${audio}?`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000', '-f', 'mp4', 'pipe:1',
    ...(subtitle !== undefined && !picture
      ? ['-map', `0:s:${subtitle}`, '-c:s', 'webvtt', '-flush_packets', '1', '-f', 'webvtt', 'pipe:3']
      : []),
  ];
}

/**
 * A loopback server between the player and Jellyfin. The credential is added here, so neither the
 * window nor ffmpeg's command line ever holds it.
 *
 *   /src/<key>   the original file, read from the server in short pieces
 *   /play/<key>  the same file converted on this machine: t = start, a = audio, s = subtitles, n = run
 */
export class MediaServer {
  readonly #client: JellyfinClient;
  readonly #ffmpeg: () => string | undefined;
  readonly #onCues: (key: string, run: number, cues: Cue[]) => void;
  readonly #files = new Map<string, MediaFile>();
  readonly #running = new Map<string, Set<ChildProcess>>();
  #server: Server | undefined;
  /** The latest few, oldest first. */
  readonly conversions: Conversion[] = [];
  base = '';

  /** ffmpeg is looked for each time, so that one installed meanwhile is found. */
  constructor(client: JellyfinClient, ffmpeg: () => string | undefined, onCues: (key: string, run: number, cues: Cue[]) => void = () => {}) {
    this.#client = client;
    this.#ffmpeg = ffmpeg;
    this.#onCues = onCues;
  }

  async start(): Promise<this> {
    this.#server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const [, kind, key = ''] = url.pathname.split('/');
      const file = this.#files.get(key);
      // A name that merely resolves to this machine is refused, so no web page can reach in.
      if (!file || req.method !== 'GET' || req.headers.host !== new URL(this.base).host) return void res.writeHead(404).end();
      const n = (name: string) => (url.searchParams.has(name) ? Math.max(0, Number(url.searchParams.get(name)) || 0) : undefined);
      if (kind === 'src') void this.#original(file, req.headers.range, res);
      else if (kind === 'play') this.#convert(key, file, n('t') ?? 0, n('a') ?? 0, n('s'), n('n') ?? 0, res);
      else res.writeHead(404).end();
    });
    this.#server.listen(0, '127.0.0.1');
    await once(this.#server, 'listening');
    this.base = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }

  get converts(): boolean {
    return this.#ffmpeg() !== undefined;
  }
  open(file: MediaFile): string {
    const key = randomBytes(16).toString('hex');
    this.#files.set(key, file);
    return key;
  }
  close(key: string): void {
    this.#files.delete(key);
    for (const p of this.#running.get(key) ?? []) p.kill('SIGKILL');
    this.#running.delete(key);
  }
  stop(): void {
    for (const key of this.#files.keys()) this.close(key);
    this.#server?.closeAllConnections();
    this.#server?.close();
  }

  async #piece(file: MediaFile, from: number, to: number, signal: AbortSignal): Promise<{ data: Buffer; total: number; type: string }> {
    for (let attempt = 0; ; attempt++) {
      try {
        this.#client.assertAllowed('GET', file.url);
        const r = await fetch(file.url, {
          redirect: 'error', signal,
          headers: { Authorization: this.#client.authorizationHeader, Range: `bytes=${from}-${to}` },
        });
        if (r.status !== 206) {
          await r.body?.cancel();
          throw new Error(`the server answered ${r.status}`);
        }
        const total = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1]);
        if (!total) throw new Error('the server gave no file size');
        return { data: Buffer.from(await r.arrayBuffer()), total, type: r.headers.get('content-type') ?? 'video/mp4' };
      } catch (e) {
        if (signal.aborted || attempt >= 3) throw e;
        await new Promise((done) => setTimeout(done, 300 * 2 ** attempt));
      }
    }
  }

  /**
   * Read in pieces of at most 8 MB. One long download would sit idle whenever the player is
   * paused, and the server drops connections that stop reading.
   */
  async #original(file: MediaFile, range: string | undefined, res: ServerResponse): Promise<void> {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      const [, a = '0', b = ''] = /^bytes=(\d+)-(\d*)$/.exec(range ?? '') ?? [];
      const start = Number(a);
      const wanted = b ? Number(b) : Infinity;
      let size = MB;
      let piece = await this.#piece(file, start, Math.min(start + size - 1, wanted), gone.signal);
      const end = Math.min(wanted, piece.total - 1);
      res.writeHead(range ? 206 : 200, {
        'Content-Type': piece.type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${piece.total}` } : {}),
      });
      for (let at = start; ; ) {
        at += piece.data.length;
        size = Math.min(size * 2, 8 * MB);
        const ahead = at <= end ? this.#piece(file, at, Math.min(at + size - 1, end), gone.signal) : undefined;
        ahead?.catch(() => {});
        if (!res.write(piece.data)) await once(res, 'drain', { signal: gone.signal });
        if (!ahead) break;
        piece = await ahead;
        if (!piece.data.length) throw new Error('the server sent nothing');
      }
      res.end();
    } catch {
      res.destroy();
    }
  }

  #convert(key: string, file: MediaFile, at: number, audio: number, subtitle: number | undefined, run: number, res: ServerResponse): void {
    const ffmpeg = this.#ffmpeg();
    if (!ffmpeg) return void res.writeHead(503).end();
    const child = spawn(ffmpeg, ffmpegArguments(file, `${this.base}/src/${key}`, at, audio, subtitle), {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      // It is a console program, and Windows would open a console for it.
      windowsHide: true,
    });
    const conversion: Conversion = { from: at, started: Date.now(), bytes: 0, said: '' };
    this.conversions.push(conversion);
    if (this.conversions.length > 5) this.conversions.shift();
    child.stdout?.on('data', (d: Buffer) => (conversion.bytes += d.length));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (conversion.said = (conversion.said + d).slice(-300)));
    const running = this.#running.get(key) ?? new Set();
    this.#running.set(key, running.add(child));
    child.on('exit', (code, signal) => {
      conversion.ended = `${signal ?? `code ${code}`} after ${Date.now() - conversion.started} ms`;
      running.delete(child);
      // An error part way must not look like the end of the film.
      if (code) res.destroy();
    });
    child.on('error', (e) => {
      conversion.ended = e.message;
      res.destroy();
    });
    const reader = new CueReader();
    const send = (cues: Cue[]) => {
      if (cues.length) this.#onCues(key, run, cues.map((c) => ({ ...c, start: c.start + at, end: c.end + at })));
    };
    const text = child.stdio[3] as import('node:stream').Readable;
    text.setEncoding('utf8').on('data', (d: string) => send(reader.push(d))).on('end', () => send(reader.end()));
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
    // ffmpeg waits while the player's buffer is full. `end: false`: the exit code decides the ending.
    child.stdout?.pipe(res, { end: false });
    child.on('close', (code) => {
      if (code === 0) res.end();
    });
    res.on('close', () => child.kill('SIGKILL'));
  }
}
