import type { MediaSourceInfo } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { estimateWork, type Device, type Work } from './device.ts';

/** `not-allowed`: this account may not convert. `no-way`: nothing Jellyfin can make plays here. `not-examined`: no file it has looked into. */
export type Refusal = 'not-allowed' | 'no-way' | 'not-examined';
const WORDS: Record<Refusal, string> = {
  'not-allowed': 'This Jellyfin account may not convert video',
  'no-way': 'Jellyfin has no way to play this on this device',
  'not-examined': 'This title has no file that Jellyfin has examined',
};
/** Never holds an address, since those carry the viewer's token. */
export class PlaybackRefused extends Error {
  override name = 'PlaybackRefused';
  readonly reason: Refusal;
  constructor(reason: Refusal) {
    super(WORDS[reason]);
    this.reason = reason;
  }
}

/** Tracks are named by their `Index` in the item's `MediaStreams`. */
export interface PlaybackOptions {
  /** One of several versions. Without it, the one Jellyfin lists first. */
  mediaSourceId?: string | undefined;
  /** Seconds from the beginning. */
  start?: number | undefined;
  /** Without it Jellyfin follows the viewer's own settings. */
  audioIndex?: number | undefined;
  /** Drawn into the picture. Null or nothing for no subtitles. */
  subtitleIndex?: number | null | undefined;
  /** Bits a second. */
  maxBitrate?: number | undefined;
}

interface Planned extends PlaybackOptions {
  itemId: string;
  mediaSourceId: string;
  /** Goes into playback reports, and stops the conversion. */
  playSessionId: string;
  /** Where the player has to jump to. Neither kind of address starts there by itself. */
  start: number;
}
/** The file as it is. The player has to send `authorization` as its Authorization header. */
export interface FilePlan extends Planned {
  kind: 'file';
  work: 'as-is';
  url: string;
  authorization: string;
}
/**
 * An HLS stream of the whole title, in which the player can jump. Its address carries the viewer's token: never log,
 * show or store it. Jellyfin starts converting at the first piece the player asks for, not before.
 */
export interface StreamPlan extends Planned {
  kind: 'stream';
  work: Exclude<Work, 'as-is'>;
  /** Jellyfin's own codes for why the file cannot be played as it is. Can be empty for a disc folder. */
  reasons: string[];
  url: string;
}
export type PlaybackPlan = FilePlan | StreamPlan;

/** Reasons that leave picture and sound as they are: only the wrapping, or which track is in it, changes. */
const WRAPPING = new Set(['ContainerNotSupported', 'VideoCodecTagNotSupported', 'SecondaryAudioNotSupported', 'AudioIsExternal', 'StreamCountExceedsLimit']);
const SOUND = new Set(['AudioCodecNotSupported', 'AudioChannelsNotSupported', 'AudioProfileNotSupported', 'AudioSampleRateNotSupported', 'AudioBitDepthNotSupported', 'AudioBitrateNotSupported']);

/** The parameters of an address. Jellyfin reads their names in any case. */
export function parameters(url: string): Map<string, string> {
  const cut = url.indexOf('?');
  return new Map([...new URLSearchParams(cut < 0 ? '' : url.slice(cut + 1))].map(([k, v]) => [k.toLowerCase(), v]));
}

/**
 * What Jellyfin is doing, from the reasons in the address it returned: they are nowhere else in its answer. A reason
 * unknown here counts as a full conversion.
 */
export function workIn(url: string, source: MediaSourceInfo, device: Device): { work: StreamPlan['work']; sound: boolean; reasons: string[] } {
  const query = parameters(url);
  const reasons = (query.get('transcodereasons') ?? '').split(',').filter(Boolean);
  const drawn = Number(query.get('subtitlestreamindex') ?? -1) >= 0 && query.get('subtitlemethod')?.toLowerCase() === 'encode';
  let sound = reasons.some((r) => SOUND.has(r));
  if (drawn || reasons.some((r) => !WRAPPING.has(r) && !SOUND.has(r))) return { work: 'converted', sound, reasons };
  // Jellyfin does not compare a disc folder with what the device plays as a file, so it can leave reasons out.
  if (source.VideoType === 'Dvd' || source.VideoType === 'BluRay') {
    const audioIndex = Number(query.get('audiostreamindex') ?? Number.NaN);
    const rest = estimateWork(source, device, Number.isNaN(audioIndex) ? {} : { audioIndex });
    if (rest === 'converted') return { work: 'converted', sound, reasons };
    sound ||= rest === 'sound-converted';
  }
  return { work: sound ? 'sound-converted' : 'repackaged', sound, reasons };
}
