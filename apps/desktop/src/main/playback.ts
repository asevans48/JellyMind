import { episodeCode, facts } from '@jellymind/app-logic';
import { directPlayBlocker, type JellyfinClient } from '@jellymind/jellyfin';
import type { Playback, Track } from '../api.ts';
import type { LibraryService } from '@jellymind/viewer';
import type { MediaServer } from './media.ts';

const VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

export async function openPlayback(
  client: JellyfinClient, library: LibraryService, media: MediaServer, id: string, options: { fromStart?: boolean; hevc: boolean },
): Promise<Playback> {
  const details = await library.details(id);
  const { card } = details;
  const item = await library.item(id);
  const source = item.MediaSources?.[0];
  const blocker = source ? directPlayBlocker(source) : 'no file';
  if (!source?.Id || blocker) throw new Error(`This file can't be played here: ${blocker ?? 'no file'}`);

  const streams = (source.MediaStreams ?? []).filter((s) => !s.IsExternal);
  const video = streams.find((s) => s.Type === 'Video');
  const audio = streams.filter((s) => s.Type === 'Audio');
  const subtitles = streams.filter((s) => s.Type === 'Subtitle');
  const label = (s: (typeof streams)[number], i: number): Track => ({ index: i, label: s.DisplayTitle || s.Language || `Track ${i + 1}` });
  const codec = video?.Codec?.toLowerCase() ?? '';
  const plays = VIDEO.has(codec) || (codec === 'hevc' && options.hevc);
  const duration = (source.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 1e7;

  const segments = await client.segments(id).catch(() => []);
  const intro = segments.find((s) => s.type === 'Intro');
  const outro = segments.find((s) => s.type === 'Outro');
  const episodes = item.SeriesId ? (await library.episodes(item.SeriesId)).map((e) => library.card(e)) : [];
  const next = episodes[episodes.findIndex((e) => e.id === id) + 1];

  return {
    key: media.open({
      url: client.directPlayUrl(id, source.Id), video: codec, interlaced: video?.IsInterlaced ?? false, height: video?.Height ?? 0,
      subtitles: subtitles.map((s) => s.Codec ?? ''),
    }),
    base: media.base,
    itemId: id,
    title: card.seriesTitle ?? card.title,
    subtitle: card.seriesTitle ? facts(episodeCode(card), card.title) : '',
    duration,
    startAt: options.fromStart ? 0 : card.position,
    direct: plays && (!audio.length || AUDIO.has(audio[0]?.Codec?.toLowerCase() ?? '')),
    audio: audio.map(label),
    subtitles: subtitles.map(label),
    ...(intro ? { intro: { start: intro.start, end: intro.end } } : {}),
    ...(outro ? { creditsAt: outro.start } : {}),
    ...(next ? { next } : {}),
  };
}
