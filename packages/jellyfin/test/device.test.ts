import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { describe, expect, it } from 'vitest';
import { deviceProfile, estimateWork, FIRE_TV } from '../src/index.ts';
import { workIn } from '../src/playback.ts';

type Source = NonNullable<BaseItemDto['MediaSources']>[number];
type Stream = NonNullable<Source['MediaStreams']>[number];
const file = (Container: string, video: Stream, sounds: Stream[], over: Source = {}): Source => ({
  VideoType: 'VideoFile', Container, MediaStreams: [{ Type: 'Video', Index: 0, ...video }, ...sounds.map((s, i): Stream => ({ Type: 'Audio', Index: i + 1, ...s }))], ...over,
});
const [H264, HEVC, AAC, AC3]: Stream[] = [{ Codec: 'h264' }, { Codec: 'hevc' }, { Codec: 'aac', Channels: 2 }, { Codec: 'ac3', Channels: 6 }];
const good = file('mov,mp4,m4a,3gp,3g2,mj2', H264 as Stream, [AAC as Stream]);

describe('the estimate for a Fire TV', () => {
  it.each<[string, string | undefined, Source, Parameters<typeof estimateWork>[2]?]>([
    ['MP4 with H.264 and AAC', 'as-is', good],
    ['the same without sound', 'as-is', file('mp4', H264 as Stream, [])],
    ['HEVC in MKV, since HLS with it was not tried', 'converted', file('mkv,webm', HEVC as Stream, [AAC as Stream])],
    ['HEVC labelled hev1', 'converted', file('mp4', { ...HEVC, CodecTag: 'hev1' }, [AAC as Stream])],
    ['10-bit H.264', 'converted', file('mp4', { ...H264, BitDepth: 10 }, [AAC as Stream])],
    ['interlaced H.264', 'converted', file('mp4', { ...H264, IsInterlaced: true }, [AAC as Stream])],
    ['5.1 AAC', 'sound-converted', file('mp4', H264 as Stream, [{ ...AAC, Channels: 6 }])],
    ['the second sound track', 'repackaged', file('mp4', H264 as Stream, [AAC as Stream, AAC as Stream]), { audioIndex: 2 }],
    ['the default track, though it is the second', 'sound-converted', file('mp4', H264 as Stream, [AAC as Stream, { ...AC3, IsDefault: true }])],
    ['a chosen subtitle', 'converted', good, { subtitleIndex: 2 }],
    ['subtitles off', 'as-is', good, { subtitleIndex: null }],
    ['a disc folder', 'converted', file('', { Codec: 'mpeg2video' }, [AC3 as Stream], { VideoType: 'Dvd' })],
    ['a file nobody examined', undefined, { MediaStreams: [] }],
  ])('%s: %s', (_, work, source, chosen) => expect(estimateWork(source, FIRE_TV, chosen)).toBe(work));
});

it('tells Jellyfin no limit, since it would assume 8 Mbit/s, and asks for subtitles in the picture', () => {
  const p = deviceProfile(FIRE_TV);
  expect(p.MaxStreamingBitrate).toBeGreaterThan(100_000_000);
  expect(p.SubtitleProfiles).toEqual([]);
  expect(p.TranscodingProfiles).toMatchObject([{ Protocol: 'hls', Container: 'ts', VideoCodec: 'h264', AudioCodec: 'aac' }]);
  expect(p.DirectPlayProfiles?.[0]?.Container?.split(',')).not.toContain('mkv');
});

describe('what Jellyfin says it is doing', () => {
  const at = (query: string) => `/videos/x/master.m3u8?${query}`;
  it.each<[string, string, string, Source?]>([
    ['another wrapping', 'repackaged', 'TranscodeReasons=ContainerNotSupported'],
    ['another track', 'repackaged', 'TranscodeReasons=SecondaryAudioNotSupported'],
    ['sound', 'sound-converted', 'TranscodeReasons=ContainerNotSupported,AudioCodecNotSupported'],
    ['picture and sound', 'converted', 'TranscodeReasons=VideoCodecNotSupported,AudioCodecNotSupported'],
    ['a reason not known here', 'converted', 'TranscodeReasons=SomethingNew'],
    ['a lower limit', 'converted', 'TranscodeReasons=ContainerBitrateExceedsLimit'],
    ['a subtitle drawn in', 'converted', 'SubtitleStreamIndex=3&SubtitleMethod=Encode&TranscodeReasons=ContainerNotSupported'],
    ['no subtitle, which it also calls Encode', 'repackaged', 'SubtitleMethod=Encode&TranscodeReasons=ContainerNotSupported'],
    ['a Blu-ray folder without reasons', 'repackaged', 'AudioStreamIndex=1', file('', H264 as Stream, [AAC as Stream], { VideoType: 'BluRay' })],
    ['an interlaced one, without reasons', 'converted', 'AudioStreamIndex=1', file('', { ...H264, IsInterlaced: true }, [AAC as Stream], { VideoType: 'BluRay' })],
  ])('%s: %s', (_, work, query, source = good) => expect(workIn(at(query), source, FIRE_TV).work).toBe(work));
});
