import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { describe, expect, it } from 'vitest';
import { ApprovalRegistry, conversionBlocker, directPlayBlocker } from '../src/index.ts';

type Source = NonNullable<BaseItemDto['MediaSources']>[number];
const ID = 'a'.repeat(32);
const good: Source = {
  Id: ID, Protocol: 'File', Path: '/media/film.mkv', VideoType: 'VideoFile', MediaStreams: [{ Type: 'Video' }],
};

describe('directPlayBlocker', () => {
  it('passes an ordinary local file', () => expect(directPlayBlocker(good)).toBeUndefined());
  it.each<[string, Partial<Source>]>([
    ['a .strm link', { Path: '/media/film.STRM' }],
    ['a remote source', { Protocol: 'Http' }],
    ['a disc folder', { VideoType: 'Dvd' }],
    ['a disc image', { VideoType: 'Iso' }],
    ['an unprobed file', { MediaStreams: [{ Type: 'Audio' }] }],
    ['a source without a path', { Path: undefined }],
    ['a live stream', { RequiresOpening: true }],
  ])('blocks %s', (_, over) => expect(directPlayBlocker({ ...good, ...over })).toBeTypeOf('string'));
});

describe('conversionBlocker', () => {
  it.each<[boolean, string, Partial<Source>]>([
    [true, 'an ordinary file', {}], [true, 'a DVD folder', { VideoType: 'Dvd' }], [true, 'a Blu-ray folder', { VideoType: 'BluRay' }],
    [false, 'a .strm link', { Path: '/media/film.STRM' }], [false, 'a remote source', { Protocol: 'Http' }], [false, 'a source marked remote', { IsRemote: true }],
    [false, 'an unprobed file', { MediaStreams: [{ Type: 'Audio' }] }], [false, 'no streams at all', { MediaStreams: undefined }],
    [false, 'an endless stream', { IsInfiniteStream: true }], [false, 'an open live stream', { LiveStreamId: 'x' }],
  ])('%s: %s', (ok, _, over) => expect(conversionBlocker({ ...good, ...over }) === undefined).toBe(ok));
});

describe('ApprovalRegistry', () => {
  it('approves only what item data has shown to be safe', () => {
    const a = new ApprovalRegistry();
    expect(a.directPlay(ID, ID)).toBe(false);
    a.learn([{ Id: ID, MediaSources: [good], ImageTags: { Primary: 't1', Logo: 't2' }, ImageBlurHashes: { Primary: { t1: 'x' } } }]);
    expect(a.directPlay(ID, ID)).toBe(true);
    expect(a.image(ID, 'Primary', 't1')).toBe(true);
    expect(a.image(ID, 'Logo', 't2')).toBe(false);
  });
  it('withdraws approval when newer data is unsafe', () => {
    const a = new ApprovalRegistry();
    a.learn([{ Id: ID, MediaSources: [good] }]);
    a.learn([{ Id: ID, MediaSources: [{ ...good, MediaStreams: [] }] }]);
    expect(a.directPlay(ID, ID)).toBe(false);
  });
  it('lets a disc folder be converted, but not fetched as a file', () => {
    const a = new ApprovalRegistry();
    a.learn([{ Id: ID, MediaSources: [{ ...good, VideoType: 'Dvd' }] }]);
    expect([a.convertible(ID, ID), a.directPlay(ID, ID)]).toEqual([true, false]);
  });
  it('lets no version be converted while another is unexamined, since the server may look at that one', () => {
    const a = new ApprovalRegistry();
    const second = 'b'.repeat(32);
    a.learn([{ Id: ID, MediaSources: [good, { ...good, Id: second, MediaStreams: [] }] }]);
    expect([a.convertible(ID, ID), a.convertible(ID, second)]).toEqual([false, false]);
    a.learn([{ Id: ID, MediaSources: [good, { ...good, Id: second }] }]);
    expect([a.convertible(ID, ID), a.convertible(ID, second)]).toEqual([true, true]);
    // Item data without files says nothing about them. A version that is gone is.
    a.learn([{ Id: ID }]);
    expect(a.convertible(ID, second)).toBe(true);
    a.learn([{ Id: ID, MediaSources: [good] }]);
    expect([a.convertible(ID, ID), a.convertible(ID, second)]).toEqual([true, false]);
  });
});
