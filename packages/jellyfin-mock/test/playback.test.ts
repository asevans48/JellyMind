import { inspect } from 'node:util';
import { conversionBlocker, estimateWork, FIRE_TV, JellyfinClient, PlaybackRefused, ReadOnlyViolation, type PlaybackPlan, type StreamPlan } from '@jellymind/jellyfin';
import type { JellyfinConfig } from '@jellymind/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLIPS, LIBRARY, MOCK_API_KEY, MOCK_USER, MockJellyfin, USER_ID, type MockMedia } from '../src/index.ts';

const ID = LIBRARY[0]?.Id ?? '';
let mock: MockJellyfin;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
});
afterEach(() => mock.stop());

const make = (over: Partial<JellyfinConfig> = {}) =>
  new JellyfinClient({ url: mock.url, readOnly: false, allowTranscode: true, allowSignIn: true, ...over }, { deviceId: 'tv 1/2', deviceName: 'test', version: '0' });
const signedIn = async () => {
  const c = make();
  await c.signIn(MOCK_USER.username, MOCK_USER.password);
  return c;
};
const play = (media: MockMedia) => mock.files.set(ID, media);
const text = (d: Uint8Array) => new TextDecoder().decode(d);
const next = (list: string, at: string) => new URL(list.split('\n').find((l) => l && !l.startsWith('#')) ?? '', at).href;
/** As a player starts: both playlists, then the first piece. */
const watch = async (c: JellyfinClient, { url }: PlaybackPlan) => {
  const main = next(text((await c.readStream(url)).data), url);
  const piece = next(text((await c.readStream(main)).data), main);
  return { main, piece, ...(await c.readStream(piece)) };
};
const stream = (p: PlaybackPlan): StreamPlan => {
  if (p.kind !== 'stream') throw new Error('not a stream');
  return p;
};
const refusal = async (asked: Promise<unknown>) => {
  const e = await asked.then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(PlaybackRefused);
  return (e as PlaybackRefused).reason;
};
const DVD = CLIPS['MKV, MPEG-2 + AC-3'];

describe('each row of the Fire TV table', () => {
  const rows: Record<keyof typeof CLIPS, { work: string; reasons?: string[]; copied?: { video: boolean; sound: boolean } }> = {
    'MP4, H.264 + AAC': { work: 'as-is' },
    'MP4, HEVC + AAC': { work: 'as-is' },
    'MKV, H.264 + AAC': { work: 'repackaged', reasons: ['ContainerNotSupported'], copied: { video: true, sound: true } },
    'MP4, H.264 + AC-3': { work: 'sound-converted', reasons: ['AudioCodecNotSupported'], copied: { video: true, sound: false } },
    'MKV, H.264 + AC-3': { work: 'sound-converted', reasons: ['ContainerNotSupported', 'AudioCodecNotSupported'], copied: { video: true, sound: false } },
    'MKV, MPEG-2 + AC-3': { work: 'converted', reasons: ['ContainerNotSupported', 'VideoCodecNotSupported', 'AudioCodecNotSupported'], copied: { video: false, sound: false } },
  };
  it.each(Object.entries(rows))('%s', async (name, { work, reasons, copied }) => {
    play(CLIPS[name as keyof typeof CLIPS]);
    const c = await signedIn();
    const plan = await c.playback(ID, FIRE_TV, { start: 12 });
    expect(plan).toMatchObject({ work, itemId: ID, start: 12, audioIndex: 1, ...(reasons ? { kind: 'stream', reasons } : { kind: 'file' }) });
    // The estimate agrees with the server's rules, which the mock follows on its own.
    const [source] = (await c.itemsById([ID], ['MediaSources']))[0]?.MediaSources ?? [];
    expect(source && estimateWork(source, FIRE_TV)).toBe(work);
    if (plan.kind === 'file') {
      expect(plan.url).toBe(c.directPlayUrl(ID, ID));
      expect(plan.url).not.toContain(c.accessToken);
      expect((await fetch(plan.url)).status).toBe(401);
      expect((await fetch(plan.url, { headers: { Authorization: plan.authorization } })).status).toBe(200);
      return;
    }
    expect(plan.url.startsWith(`${mock.url}/videos/`)).toBe(true);
    expect(mock.conversions).toEqual([]);
    expect(await watch(c, plan)).toMatchObject({ type: 'video/mp2t' });
    expect(mock.conversions).toEqual([{ itemId: ID, playSessionId: plan.playSessionId, deviceId: 'tv 1/2', copied }]);
    await c.stopConversion(plan.playSessionId);
    expect(mock.conversions).toEqual([]);
  });
});

describe('what cannot be played', () => {
  it.each<[string, Partial<MockMedia>]>([
    ['no known picture', { streams: [{ Type: 'Audio', Index: 0, Codec: 'aac' }] }],
    ['a .strm link', { source: { Path: '/media/x.strm' } }],
    ['a remote file', { source: { Protocol: 'Http', IsRemote: true } }],
    ['a live stream', { source: { IsInfiniteStream: true } }],
  ])('refuses %s without asking', async (_, over) => {
    play({ ...DVD, ...over });
    const c = await signedIn();
    expect(await refusal(c.playback(ID, FIRE_TV))).toBe('not-examined');
    expect(mock.requests.filter((r) => r.route.includes('PlaybackInfo'))).toEqual([]);
  });
  it('refuses a title without a file, and a version that is not there', async () => {
    const c = await signedIn();
    expect(await refusal(c.playback(ID, FIRE_TV))).toBe('not-examined');
    play(DVD);
    expect(await refusal(c.playback(ID, FIRE_TV, { mediaSourceId: 'f'.repeat(32) }))).toBe('not-examined');
  });
  const may = { video: true, sound: true, repackage: true };
  const none = { video: false, sound: false, repackage: false };
  it.each([
    ['nothing at all', DVD, none], ['no video, where Jellyfin would send it unconverted', DVD, { ...may, video: false }],
    ['sound only, where its answer is no HLS address', DVD, { ...none, sound: true }], ['no sound', CLIPS['MKV, H.264 + AC-3'], { ...may, sound: false }],
  ])('says that the account may convert %s', async (_, media, rights) => {
    play(media);
    mock.rights.set(USER_ID, rights);
    const c = await signedIn();
    expect(await refusal(c.playback(ID, FIRE_TV))).toBe('not-allowed');
    expect(mock.conversions).toEqual([]);
  });
  it('respects the same limits with an API key, which Jellyfin itself would not', async () => {
    play(DVD);
    mock.rights.set(USER_ID, { ...may, video: false });
    const c = make({ apiKey: MOCK_API_KEY, username: MOCK_USER.username });
    await c.connect();
    expect(await refusal(c.playback(ID, FIRE_TV))).toBe('not-allowed');
  });
  it('still plays what such an account may: a file as it is, and one repackaged', async () => {
    mock.rights.set(USER_ID, { ...none, repackage: true });
    const c = await signedIn();
    play(CLIPS['MP4, H.264 + AAC']);
    expect((await c.playback(ID, FIRE_TV)).work).toBe('as-is');
    play(CLIPS['MKV, H.264 + AAC']);
    expect((await c.playback(ID, FIRE_TV)).work).toBe('repackaged');
  });
  it('says that there is no way when Jellyfin finds none', async () => {
    play(DVD);
    const c = await signedIn();
    // The file goes away between reading about it and asking.
    const real = c.itemsById.bind(c);
    c.itemsById = async (ids, fields) => {
      const items = await real(ids, fields);
      mock.files.delete(ID);
      return items;
    };
    expect(await refusal(c.playback(ID, FIRE_TV))).toBe('no-way');
  });
  it('asks nothing when converting is off', async () => {
    play(DVD);
    const c = make({ apiKey: MOCK_API_KEY, username: MOCK_USER.username, allowTranscode: false });
    await c.connect();
    await expect(c.playback(ID, FIRE_TV)).rejects.toBeInstanceOf(ReadOnlyViolation);
    await expect(c.stopConversion('a'.repeat(32))).rejects.toBeInstanceOf(ReadOnlyViolation);
    expect(mock.writes).toEqual([]);
  });
});

describe('choosing and stopping', () => {
  it('leaves nothing running after another subtitle, sound track or limit', async () => {
    play({ ...DVD, streams: [...DVD.streams, { Type: 'Audio', Index: 3, Codec: 'aac', Channels: 2 }] });
    const c = await signedIn();
    let plan = await c.playback(ID, FIRE_TV);
    await watch(c, plan);
    for (const change of [{ audioIndex: 3, start: 30 }, { subtitleIndex: 2 }, { maxBitrate: 2_000_000 }, { subtitleIndex: null }]) {
      const before = plan.playSessionId;
      plan = await c.changePlayback(plan, FIRE_TV, change);
      expect(plan.playSessionId).not.toBe(before);
      expect(plan).toMatchObject({ start: 30, audioIndex: 3, ...change });
      expect(mock.conversions).toEqual([]);
      await watch(c, plan);
      expect(mock.conversions.map((x) => x.playSessionId)).toEqual([plan.playSessionId]);
    }
    await c.stopConversion(plan.playSessionId);
    await c.stopConversion(plan.playSessionId);
    expect(mock.conversions).toEqual([]);
  });
  it('starts again when the player asks for a piece after the stop, so the player has to stop first', async () => {
    play(DVD);
    const c = await signedIn();
    const plan = await c.playback(ID, FIRE_TV);
    const { piece } = await watch(c, plan);
    await c.stopConversion(plan.playSessionId);
    await c.readStream(piece);
    expect(mock.conversions).toHaveLength(1);
  });
  it('converts a file that plays as it is when a subtitle is chosen, and repackages it for its second sound track', async () => {
    play({ ...CLIPS['MP4, H.264 + AAC'], streams: [...CLIPS['MP4, H.264 + AAC'].streams, { Type: 'Audio', Index: 3, Codec: 'aac', Channels: 2 }] });
    const c = await signedIn();
    const file = await c.playback(ID, FIRE_TV);
    expect(file.kind).toBe('file');
    expect(stream(await c.changePlayback(file, FIRE_TV, { audioIndex: 3 }))).toMatchObject({ work: 'repackaged', reasons: ['SecondaryAudioNotSupported'] });
    expect(stream(await c.changePlayback(file, FIRE_TV, { subtitleIndex: 2 }))).toMatchObject({ work: 'converted', reasons: ['SubtitleCodecNotSupported'] });
    expect(mock.requests.some((r) => r.route.startsWith('DELETE'))).toBe(false);
  });
  it('does not let Jellyfin draw in a subtitle that nobody chose', async () => {
    play({ ...CLIPS['MP4, H.264 + AAC'], source: { DefaultSubtitleStreamIndex: 2 } });
    expect((await (await signedIn()).playback(ID, FIRE_TV)).work).toBe('as-is');
  });
  it('converts a disc folder, which cannot be fetched', async () => {
    play({ ...DVD, container: '', source: { VideoType: 'Dvd' } });
    const c = await signedIn();
    expect((await c.playback(ID, FIRE_TV)).work).toBe('converted');
    expect(() => c.directPlayUrl(ID, ID)).toThrow(ReadOnlyViolation);
  });
  it('works in read-only mode, where only the question and the stop are not GET', async () => {
    play(DVD);
    const c = make({ apiKey: MOCK_API_KEY, username: MOCK_USER.username, readOnly: true });
    await c.connect();
    const plan = await c.playback(ID, FIRE_TV);
    await watch(c, plan);
    await c.stopConversion(plan.playSessionId);
    expect(mock.writes.map((r) => r.route)).toEqual(['POST /Items/{itemId}/PlaybackInfo', 'DELETE /Videos/ActiveEncodings']);
  });
});

describe('the token', () => {
  it('is in the address of the stream, and in no log or error', async () => {
    play(DVD);
    const c = await signedIn();
    const token = c.accessToken;
    const plan = await c.playback(ID, FIRE_TV);
    expect(plan.url).toContain(token);
    const { piece } = await watch(c, plan);
    const errors: unknown[] = [];
    const fails = async (run: () => unknown) => {
      try {
        await run();
      } catch (e) {
        errors.push(e);
      }
    };
    await fails(() => c.readStream(plan.url.replace(/PlaySessionId=\w+/, '')));
    await fails(() => c.readStream(`${plan.url}&LiveStreamId=x`));
    await fails(() => c.readStream(piece.replace('runtimeTicks', 'tag')));
    mock.files.clear();
    await fails(() => c.readStream(plan.url));
    await fails(() => c.playback(ID, FIRE_TV));
    await mock.stop();
    await fails(() => c.readStream(plan.url));
    await fails(() => c.playback(ID, FIRE_TV));
    await fails(() => c.stopConversion(plan.playSessionId));
    expect(errors).toHaveLength(8);
    // Everything there is to see of an error, not only its message.
    for (const e of errors) expect(inspect(e, { depth: 10, showHidden: true })).not.toContain(token);
    expect(JSON.stringify(c.log)).not.toContain(token);
    expect(c.log.some((l) => l.path.endsWith('/master.m3u8') && l.allowed)).toBe(true);
  });
  it('is needed for playlists, pieces and the stop', async () => {
    play(DVD);
    const c = await signedIn();
    const { main, piece } = await watch(c, await c.playback(ID, FIRE_TV));
    for (const url of [main, piece]) expect((await fetch(url.replace(/ApiKey=\w+/, 'ApiKey=wrong'))).status).toBe(401);
    expect((await fetch(`${mock.url}/Videos/ActiveEncodings?deviceId=x&playSessionId=${'a'.repeat(32)}`, { method: 'DELETE' })).status).toBe(401);
  });
});

it('describes every clip as a file the server has examined', () => {
  for (const { streams } of Object.values(CLIPS)) {
    expect(conversionBlocker({ Id: ID, Protocol: 'File', Path: '/media/x.mkv', VideoType: 'VideoFile', MediaStreams: streams as never })).toBeUndefined();
  }
});
