import type { DeviceProfile, MediaSourceInfo, MediaStream, ProfileCondition } from '@jellyfin/sdk/lib/generated-client/models/index.js';

/** What has to happen to a file before a device can play it, from least to most work for the server. */
export type Work = 'as-is' | 'repackaged' | 'sound-converted' | 'converted';

/** What a device can play. The profile sent to Jellyfin and the estimate below are both made from it. */
export interface Device {
  name: string;
  /** Files it plays and can jump in. Names are Jellyfin's, in lower case. */
  file: { containers: readonly string[]; video: readonly string[]; audio: readonly string[] };
  /** What it plays inside HLS. The first of each is what Jellyfin converts to. */
  stream: { video: readonly string[]; audio: readonly string[] };
  audioChannels: number;
  bitDepth: number;
  interlaced: boolean;
  /** How HEVC in an MP4 file has to be labelled. */
  hevcTags: readonly string[];
  /** Whether it can play another sound track of a file than the first one. */
  picksSound: boolean;
}

/**
 * From `spikes/vega` on Amazon's virtual device, 2026-12-27; see "Fire TV: what the Vega test app showed" in the plan.
 *
 * Shown there: MP4 with H.264 or HEVC and AAC plays and jumps, and so does HLS with H.264 and AAC. MKV cannot jump, so
 * it is not listed. AC-3 and MPEG-2 do not play. Every clip was 720p at 30 frames, progressive, 8 bits, with one stereo track.
 *
 * Not shown, so the safe side is assumed. Wrong here costs the server work; wrong the other way is a picture that never
 * starts, without an error. To be tried on a real stick:
 */
export const FIRE_TV: Device = {
  name: 'JellyMind Fire TV',
  // m4v is MP4 under another ending. Jellyfin also calls .mov files mp4, and nothing in its data tells them apart.
  file: { containers: ['mp4', 'm4v'], video: ['h264', 'hevc'], audio: ['aac'] },
  // Assumed: no HEVC inside HLS, so HEVC in MKV is converted in full.
  stream: { video: ['h264'], audio: ['aac'] },
  // Assumed: no more than stereo.
  audioChannels: 2,
  // Assumed: no 10-bit picture, which leaves out HDR too.
  bitDepth: 8,
  // Assumed: no interlaced H.264 or HEVC. This also makes Jellyfin deinterlace DVD rips when it converts them.
  interlaced: false,
  // Assumed: the other label, hev1, does not play.
  hevcTags: ['hvc1'],
  // Assumed: only the first sound track of a file can be heard.
  picksSound: false,
};

/** Jellyfin takes 8 Mbit/s when a profile names no limit, and would convert a larger file for that alone. This is no limit in practice. */
const NO_BITRATE_LIMIT = 120_000_000;

/** The same description in Jellyfin's words. */
export function deviceProfile(device: Device): DeviceProfile {
  const condition = (Condition: ProfileCondition['Condition'], Property: ProfileCondition['Property'], Value: string): ProfileCondition => ({ Condition, Property, Value, IsRequired: false });
  const picture = [
    condition('LessThanEqual', 'VideoBitDepth', String(device.bitDepth)),
    ...(device.interlaced ? [] : [condition('NotEquals', 'IsInterlaced', 'true')]),
  ];
  return {
    Name: device.name,
    MaxStreamingBitrate: NO_BITRATE_LIMIT,
    DirectPlayProfiles: [{ Type: 'Video', Container: device.file.containers.join(), VideoCodec: device.file.video.join(), AudioCodec: device.file.audio.join() }],
    TranscodingProfiles: [{
      Type: 'Video', Context: 'Streaming', Protocol: 'hls', Container: 'ts', VideoCodec: device.stream.video.join(), AudioCodec: device.stream.audio.join(),
      MaxAudioChannels: String(device.audioChannels),
    }],
    CodecProfiles: [
      { Type: 'Video', Codec: [...new Set([...device.file.video, ...device.stream.video])].join(), Conditions: picture },
      { Type: 'Video', Codec: 'hevc', Conditions: [condition('EqualsAny', 'VideoCodecTag', device.hevcTags.join('|'))] },
      {
        Type: 'VideoAudio', Codec: [...new Set([...device.file.audio, ...device.stream.audio])].join(),
        Conditions: [condition('LessThanEqual', 'AudioChannels', String(device.audioChannels)), ...(device.picksSound ? [] : [condition('Equals', 'IsSecondaryAudio', 'false')])],
      },
    ],
    // None, so Jellyfin draws a chosen subtitle into the picture. Separate text tracks come later.
    SubtitleProfiles: [],
  };
}

const has = (list: readonly string[], name: string | null | undefined) => name !== undefined && name !== null && list.includes(name.toLowerCase());
/** The sound Jellyfin plays when nobody chose: its own choice, then the file's default, then the first. */
function soundOf(source: MediaSourceInfo, index: number | undefined): MediaStream | undefined {
  const all = (source.MediaStreams ?? []).filter((s) => s.Type === 'Audio');
  return all.find((s) => s.Index === (index ?? source.DefaultAudioStreamIndex)) ?? all.find((s) => s.IsDefault) ?? all[0];
}

/**
 * What a file will probably need on a device, from media source data already read. Undefined when Jellyfin has not
 * examined the file, or it has no picture.
 *
 * An estimate, for screens, tests and counting a library. The answer always comes from Jellyfin: `JellyfinClient.playback`.
 */
export function estimateWork(source: MediaSourceInfo, device: Device, chosen: { audioIndex?: number | undefined; subtitleIndex?: number | null | undefined } = {}): Work | undefined {
  const video = source.MediaStreams?.find((s) => s.Type === 'Video');
  if (!video) return undefined;
  const sound = soundOf(source, chosen.audioIndex);
  const first = source.MediaStreams?.find((s) => s.Type === 'Audio' && !s.IsExternal);
  // What is unknown passes, as it does in Jellyfin.
  const picture = (video.BitDepth ?? 0) <= device.bitDepth && (device.interlaced || !video.IsInterlaced);
  const channels = (sound?.Channels ?? 0) <= device.audioChannels;
  const drawn = (chosen.subtitleIndex ?? -1) >= 0;

  if (drawn || !picture) return 'converted';
  const tagged = video.Codec?.toLowerCase() !== 'hevc' || !video.CodecTag || has(device.hevcTags, video.CodecTag);
  const asFile = source.VideoType === 'VideoFile' && (source.Container ?? '').split(',').some((c) => has(device.file.containers, c))
    && has(device.file.video, video.Codec) && tagged
    && (!sound || (has(device.file.audio, sound.Codec) && channels && !sound.IsExternal && (device.picksSound || sound.Index === first?.Index)));
  if (asFile) return 'as-is';
  if (!has(device.stream.video, video.Codec)) return 'converted';
  return !sound || (has(device.stream.audio, sound.Codec) && channels) ? 'repackaged' : 'sound-converted';
}
