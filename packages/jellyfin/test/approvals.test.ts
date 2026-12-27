import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { describe, expect, it } from 'vitest';
import { ApprovalRegistry, directPlayBlocker } from '../src/index.ts';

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
});
