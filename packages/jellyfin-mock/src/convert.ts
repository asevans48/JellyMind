/**
 * How Jellyfin 12.4 decides what to do with a file, and the HLS it serves. Follows StreamBuilder, MediaInfoHelper and
 * DynamicHlsPlaylistGenerator in its source, for the parts of a device profile that JellyMind uses; it throws on others
 * rather than guess. It works from the profile that was sent, and shares no code with the client's own estimate.
 */
import { execFile } from 'node:child_process';

type Json = Record<string, unknown>;
interface Condition { Condition: string; Property: string; Value: string }
interface CodecRule { Type: string; Codec: string; Conditions: Condition[] }
export interface Profile {
  MaxStreamingBitrate?: number;
  DirectPlayProfiles?: { Type: string; Container: string; VideoCodec: string; AudioCodec: string }[];
  TranscodingProfiles?: { Type: string; Container: string; Protocol: string; VideoCodec: string; AudioCodec: string; MaxAudioChannels?: string }[];
  CodecProfiles?: CodecRule[];
  SubtitleProfiles?: Json[];
}
/** What the user may ask for, as in Jellyfin's user settings. */
export interface Rights { video: boolean; sound: boolean; repackage: boolean }
export interface Question {
  itemId: string;
  source: Json;
  profile: Profile;
  rights: Rights;
  deviceId: string;
  token: string;
  playSessionId: string;
  audioIndex: number | undefined;
  subtitleIndex: number | undefined;
  maxBitrate: number | undefined;
}

const TICKS = 10_000_000;
const lists = (list: string | undefined, name: unknown) => !list || String(name ?? '').toLowerCase().split(',').some((n) => n !== '' && list.toLowerCase().split(',').includes(n));
const REASONS: Record<string, string> = {
  VideoBitDepth: 'VideoBitDepthNotSupported', IsInterlaced: 'InterlacedVideoNotSupported', VideoCodecTag: 'VideoCodecTagNotSupported',
  AudioChannels: 'AudioChannelsNotSupported', IsSecondaryAudio: 'SecondaryAudioNotSupported',
};

/** The reasons for the conditions of a profile that a stream does not meet. What is unknown passes. */
function failures(profile: Profile, type: string, codec: unknown, values: Json): string[] {
  const conditions = (profile.CodecProfiles ?? []).filter((p) => p.Type === type && lists(p.Codec, codec)).flatMap((p) => p.Conditions);
  return conditions.flatMap(({ Condition: how, Property, Value }) => {
    const reason = REASONS[Property];
    if (!reason) throw new Error(`The mock does not know the condition ${Property}`);
    const value = values[Property];
    if (value === undefined || value === null || value === '') return [];
    const text = String(value).toLowerCase();
    const wanted = Value.toLowerCase();
    const met = how === 'LessThanEqual' ? Number(value) <= Number(Value) : how === 'Equals' ? text === wanted : how === 'NotEquals' ? text !== wanted
      : how === 'EqualsAny' ? wanted.split('|').includes(text) : undefined;
    if (met === undefined) throw new Error(`The mock does not know the comparison ${how}`);
    return met ? [] : [reason];
  });
}

/** The media source as `PlaybackInfo` returns it. */
export function answer(q: Question): Json {
  const { source, profile, rights } = q;
  const streams = (source['MediaStreams'] ?? []) as Json[];
  const of = (type: string) => streams.filter((s) => s['Type'] === type);
  const video = of('Video')[0] ?? {};
  const sounds = of('Audio');
  const sound = sounds.find((s) => s['Index'] === (q.audioIndex ?? source['DefaultAudioStreamIndex'])) ?? sounds.find((s) => s['IsDefault']) ?? sounds[0];
  const subtitleIndex = q.subtitleIndex ?? (source['DefaultSubtitleStreamIndex'] as number | undefined);
  const subtitle = of('Subtitle').find((s) => s['Index'] === subtitleIndex);
  if (subtitle && profile.SubtitleProfiles?.length) throw new Error('The mock only draws subtitles into the picture');

  const limit = q.maxBitrate ?? profile.MaxStreamingBitrate ?? 8_000_000;
  const reasons = new Set<string>();
  const add = (list: string[]) => list.forEach((r) => reasons.add(r));
  const picture = failures(profile, 'Video', video['Codec'], { VideoBitDepth: video['BitDepth'], IsInterlaced: video['IsInterlaced'], VideoCodecTag: video['CodecTag'] });
  const heard = (second: boolean) => failures(profile, 'VideoAudio', sound?.['Codec'], { AudioChannels: sound?.['Channels'], IsSecondaryAudio: second });

  // Neither a disc folder nor a file over the limit is compared with what the device plays.
  if (Number(source['Bitrate'] ?? 40_000_000) > limit) reasons.add('ContainerBitrateExceedsLimit');
  else if (source['VideoType'] !== 'Dvd' && source['VideoType'] !== 'BluRay') {
    const files = profile.DirectPlayProfiles?.filter((p) => p.Type === 'Video') ?? [];
    if (files.length !== 1) throw new Error('The mock compares with one kind of file');
    if (!lists(files[0]?.Container, source['Container'])) reasons.add('ContainerNotSupported');
    add(lists(files[0]?.VideoCodec, video['Codec']) ? picture : ['VideoCodecNotSupported']);
    if (sound) add(lists(files[0]?.AudioCodec, sound['Codec']) ? heard(sound !== sounds[0]) : ['AudioCodecNotSupported']);
    if (subtitle) reasons.add('SubtitleCodecNotSupported');
    if (!reasons.size) return { ...source, SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: true, DefaultAudioStreamIndex: sound?.['Index'] };
  }

  const to = rights.video || rights.repackage ? profile.TranscodingProfiles?.find((p) => p.Type === 'Video') : undefined;
  const [codecs, soundCodecs] = [to?.VideoCodec ?? '', to?.AudioCodec ?? ''];
  const options: string[] = [];
  if (to) {
    if (!lists(codecs, video['Codec'])) reasons.add('VideoCodecNotSupported');
    if (sound && !lists(soundCodecs, sound['Codec'])) reasons.add('AudioCodecNotSupported');
    else if (sound) add(heard(false));
    for (const c of codecs.split(',')) {
      const wanted = profile.CodecProfiles?.filter((p) => p.Type === 'Video' && lists(p.Codec, c)).flatMap((p) => p.Conditions) ?? [];
      for (const w of wanted) {
        if (w.Property === 'IsInterlaced') options.push(`${c}-deinterlace=true`);
        if (w.Property === 'VideoBitDepth') options.push(`${c}-videobitdepth=${w.Value}`);
      }
    }
  }
  const supported = (profile.TranscodingProfiles?.length ?? 0) > 0 && (rights.video || rights.sound || rights.repackage);
  const dashed = q.itemId.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const audioBitrate = 128_000 * Math.min(Number(sound?.['Channels'] ?? 2), 2);
  const query = [
    `DeviceId=${encodeURIComponent(q.deviceId)}`, `MediaSourceId=${String(source['Id'])}`, ...(to ? [`VideoCodec=${codecs}`, `AudioCodec=${soundCodecs}`] : []),
    ...(sound ? [`AudioStreamIndex=${String(sound['Index'])}`] : []), ...(subtitle ? [`SubtitleStreamIndex=${String(subtitleIndex)}`] : []),
    ...(to ? [`VideoBitrate=${limit - audioBitrate}`, `AudioBitrate=${audioBitrate}`, `SegmentContainer=${to.Container}`] : []),
    `PlaySessionId=${q.playSessionId}`, `ApiKey=${q.token}`, ...(to?.MaxAudioChannels ? [`TranscodingMaxAudioChannels=${to.MaxAudioChannels}`] : []),
    'RequireAvc=false', 'EnableAudioVbrEncoding=true', ...(subtitleIndex === undefined ? [] : ['SubtitleMethod=Encode']), ...options,
    ...(reasons.size ? [`TranscodeReasons=${[...reasons].join(',')}`] : []),
  ].join('&');
  return {
    ...source, SupportsDirectPlay: false, SupportsDirectStream: false, SupportsTranscoding: supported, DefaultAudioStreamIndex: sound?.['Index'],
    // An account that may convert sound only gets an address that is not HLS and names no format.
    ...(supported ? { TranscodingUrl: `/videos/${dashed}/${to?.Protocol === 'hls' ? 'master.m3u8' : 'stream'}?${query}` } : {}),
    ...(supported && to ? { TranscodingContainer: to.Container, TranscodingSubProtocol: to.Protocol } : {}),
  };
}

/**
 * What the server's converter leaves alone. An account without the right to convert gets everything unconverted, also
 * what the device cannot play.
 */
export function copied(query: Map<string, string>, source: Json, rights: Rights): { video: boolean; sound: boolean } {
  const streams = (source['MediaStreams'] ?? []) as Json[];
  const video = streams.find((s) => s['Type'] === 'Video') ?? {};
  const sound = streams.find((s) => s['Type'] === 'Audio' && String(s['Index']) === query.get('audiostreamindex'));
  const codec = String(video['Codec']).toLowerCase();
  const drawn = query.has('subtitlestreamindex') && query.get('subtitlemethod') === 'Encode';
  const limits = Number(video['BitRate'] ?? 0) > Number(query.get('videobitrate') ?? Infinity) || Number(video['BitDepth'] ?? 0) > Number(query.get(`${codec}-videobitdepth`) ?? Infinity);
  const fits = lists(query.get('videocodec') ?? '-', codec) && !drawn && !limits && !(video['IsInterlaced'] && query.get(`${codec}-deinterlace`) === 'true');
  const heard = lists(query.get('audiocodec') ?? '-', sound?.['Codec']) && Number(sound?.['Channels'] ?? 0) <= Number(query.get('transcodingmaxaudiochannels') ?? Infinity);
  return { video: fits || !rights.video, sound: heard || !rights.sound };
}

/** Seconds in a piece. */
export const pieceLength = (videoCopied: boolean) => (videoCopied ? 6 : 3);
export const masterPlaylist = (search: string) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=4000000\nmain.m3u8${search}\n`;
export function mainPlaylist(search: string, seconds: number, length: number): string {
  const pieces = Array.from({ length: Math.ceil(seconds / length) }, (_, i) => {
    const long = Math.min(length, seconds - i * length);
    return `#EXTINF:${long.toFixed(6)}, nodesc\nhls1/main/${i}.ts${search}&runtimeTicks=${i * length * TICKS}&actualSegmentLengthTicks=${Math.round(long * TICKS)}\n`;
  });
  return `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${length}\n#EXT-X-MEDIA-SEQUENCE:0\n${pieces.join('')}#EXT-X-ENDLIST\n`;
}

/** Ten empty packets: the right shape, with nothing to see. For when there is no ffmpeg or no real file. */
export const EMPTY_PIECE = Buffer.concat(Array.from({ length: 10 }, () => Buffer.concat([Buffer.from([0x47, 0x1f, 0xff, 0x10]), Buffer.alloc(184, 0xff)])));
/** A piece really converted. Subtitles are not drawn in, which the real server would do. */
export function convertPiece(ffmpeg: string, file: string, piece: { start: number; seconds: number; audioIndex: string | undefined; copied: { video: boolean; sound: boolean } }): Promise<Buffer> {
  const args = [
    '-v', 'error', '-ss', String(piece.start), '-i', file, '-t', String(piece.seconds), '-map', '0:v:0', ...(piece.audioIndex ? ['-map', `0:${piece.audioIndex}`] : []),
    ...(piece.copied.video ? ['-c:v', 'copy'] : ['-vf', 'yadif', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']),
    ...(piece.copied.sound ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2']), '-output_ts_offset', String(piece.start), '-f', 'mpegts', 'pipe:1',
  ];
  return new Promise((done, fail) => {
    execFile(ffmpeg, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (e, out) => (e ? fail(new Error('ffmpeg could not convert a piece')) : done(out)));
  });
}
