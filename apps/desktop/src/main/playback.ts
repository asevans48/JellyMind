import { directPlayBlocker, type JellyfinClient } from '@jellymind/jellyfin';
import { toPlay, trackLabel, type LibraryService } from '@jellymind/viewer';
import type { Playback, Track } from '../api.ts';
import { noFfmpeg } from './ffmpeg.ts';
import type { MediaServer } from './media.ts';

const VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

export async function openPlayback(
  client: JellyfinClient, library: LibraryService, media: MediaServer, id: string, options: { fromStart?: boolean; hevc: boolean },
): Promise<Playback> {
  const { source, streams: all, ...about } = await toPlay(client, library, id, options);
  const blocker = source ? directPlayBlocker(source) : 'no file';
  if (!source?.Id || blocker) throw new Error(`This file can't be played here: ${blocker ?? 'no file'}`);

  const streams = all.filter((s) => !s.IsExternal);
  const video = streams.find((s) => s.Type === 'Video');
  const audio = streams.filter((s) => s.Type === 'Audio');
  const subtitles = streams.filter((s) => s.Type === 'Subtitle');
  const track = (s: (typeof streams)[number], index: number): Track => ({ index, label: trackLabel(s, index) });
  const codec = video?.Codec?.toLowerCase() ?? '';
  const plays = VIDEO.has(codec) || (codec === 'hevc' && options.hevc);
  const direct = plays && (!audio.length || AUDIO.has(audio[0]?.Codec?.toLowerCase() ?? ''));
  const converts = media.converts;
  if (!direct && !converts) throw new Error(noFfmpeg());

  return {
    ...about,
    key: media.open({
      url: client.directPlayUrl(id, source.Id), video: codec, interlaced: video?.IsInterlaced ?? false, height: video?.Height ?? 0,
      subtitles: subtitles.map((s) => s.Codec ?? ''),
    }),
    base: media.base,
    direct,
    ...(converts ? {} : { cannotConvert: noFfmpeg() }),
    audio: audio.map(track),
    subtitles: subtitles.map(track),
  };
}
