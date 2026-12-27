import { describe, expect, it } from 'vitest';
import { decide, RULES, type Approvals, type PolicyMode } from '../src/policy.ts';
import { loadSpec } from '../src/spec.ts';

const ID = 'a'.repeat(32);
const LOCKED: PolicyMode = { readOnly: true, allowTranscode: false, allowSignIn: false };
const OPEN: PolicyMode = { readOnly: false, allowTranscode: true, allowSignIn: true };
const all: Approvals = { directPlay: () => true, image: () => true };
const get = (url: string, approvals?: Approvals) => decide({ method: 'GET', url }, LOCKED, approvals).allowed;

const operations = Object.entries(loadSpec().paths).flatMap(([template, ops]) =>
  Object.keys(ops)
    .filter((m) => ['get', 'head', 'post', 'put', 'delete', 'patch'].includes(m))
    .map((m) => ({ method: m.toUpperCase(), template })),
);
const fill = (t: string) =>
  t
    .replace(/\{(?:\w*[iI]ndex|width|maxWidth|maxHeight)\}/g, '1')
    .replace('{imageType}', 'Primary')
    .replace('{routeFormat}', 'vtt')
    .replace(/\{\w+\}/g, ID);
/** Between them, these satisfy every rule's query check. */
const QUERIES = [`?parentId=${ID}&tag=x`, `?static=true&mediaSourceId=${ID}`];

const passing = (mode: PolicyMode) =>
  operations
    .filter((o) =>
      QUERIES.some(
        (q) => decide({ method: o.method, url: fill(o.template) + q, body: { AutoOpenLiveStream: false } }, mode, all).allowed,
      ),
    )
    .map((o) => `${o.method} ${o.template}`)
    .toSorted();

describe('policy against the whole OpenAPI spec', () => {
  it('covers a plausible number of operations', () => expect(operations.length).toBeGreaterThan(350));

  it('uses only routes that exist in the spec', () => {
    const known = new Set(operations.map((o) => `${o.method} ${o.template}`));
    expect(RULES.map((r) => `${r.method} ${r.template}`).filter((r) => !known.has(r))).toEqual([]);
  });

  it('lets exactly the reviewed reads through in read-only mode', () => {
    expect(passing(LOCKED)).toEqual([
      'GET /Genres',
      'GET /Items',
      'GET /Items/{itemId}/Images/{imageType}',
      'GET /Items/{itemId}/Images/{imageType}/{imageIndex}',
      'GET /Library/VirtualFolders',
      'GET /MediaSegments/{itemId}',
      'GET /QuickConnect/Enabled',
      'GET /Shows/NextUp',
      'GET /System/Info/Public',
      'GET /UserItems/Resume',
      'GET /Users',
      'GET /Users/Me',
      'GET /Users/{userId}',
      'GET /Videos/{itemId}/Trickplay/{width}/{index}.jpg',
      'GET /Videos/{itemId}/stream',
      'GET /Videos/{routeItemId}/{routeMediaSourceId}/Subtitles/{routeIndex}/Stream.{routeFormat}',
    ]);
  });

  it('never allows metadata, library or admin writes, even with every switch open', () => {
    expect(passing(OPEN).filter((o) => !o.startsWith('GET '))).toEqual([
      'DELETE /UserFavoriteItems/{itemId}',
      'DELETE /UserItems/{itemId}/Rating',
      'DELETE /UserPlayedItems/{itemId}',
      'POST /Items/{itemId}/PlaybackInfo',
      'POST /QuickConnect/Initiate',
      'POST /Sessions/Playing',
      'POST /Sessions/Playing/Progress',
      'POST /Sessions/Playing/Stopped',
      'POST /UserFavoriteItems/{itemId}',
      'POST /UserItems/{itemId}/Rating',
      'POST /UserPlayedItems/{itemId}',
      'POST /Users/AuthenticateByName',
      'POST /Users/AuthenticateWithQuickConnect',
    ]);
  });
});

describe('GET routes that write on Jellyfin 12.4', () => {
  it.each([
    ['person refresh', `/Items/${ID}`],
    ['image record rewrite', `/Items/${ID}/Images`],
    ['view creation', '/UserViews'],
    ['view creation through an unscoped query', '/Items?recursive=true'],
    ['view creation through unscoped resume', '/UserItems/Resume?limit=5'],
    ['genre creation', '/Genres/Nope'],
    ['studio creation through a filter', `/Items?parentId=${ID}&Studios=Nope`],
    ['artist creation through a filter', `/Items?ids=${ID}&artists=Nope`],
    ['probe and refresh', `/Items/${ID}/PlaybackInfo`],
  ])('blocks %s', (_, url) => expect(get(url, all)).toBe(false));
});

describe('streams and images', () => {
  const stream = `/Videos/${ID}/stream`;
  it('allows a vetted static stream', () => expect(get(`${stream}?static=true&mediaSourceId=${ID}`, all)).toBe(true));
  it.each([
    ['unvetted source', `?static=true&mediaSourceId=${ID}`, undefined],
    ['static=false', `?static=false&mediaSourceId=${ID}`, all],
    ['static missing', `?mediaSourceId=${ID}`, all],
    ['static repeated', `?static=true&static=false&mediaSourceId=${ID}`, all],
    ['static repeated in another case', `?static=true&Static=false&mediaSourceId=${ID}`, all],
    ['extra encoding parameter', `?static=true&mediaSourceId=${ID}&videoCodec=h264`, all],
  ])('blocks %s', (_, q, approvals) => expect(get(stream + q, approvals)).toBe(false));
  it('blocks HLS unless transcoding is allowed', () => {
    const url = `/videos/${ID}/master.m3u8?x=1`;
    expect(get(url, all)).toBe(false);
    expect(decide({ method: 'GET', url }, { ...LOCKED, allowTranscode: true }).allowed).toBe(true);
  });
  it('blocks unvetted images', () => expect(get(`/Items/${ID}/Images/Primary?tag=x`)).toBe(false));
});

describe('paths the server could read differently', () => {
  it.each(['/Items/../Users', '/Items%2F..', '//Items', '/Items\\x', '/Users/./Me', 'Items', '/Users;x'])(
    'blocks %s', (url) => expect(get(url, all)).toBe(false),
  );
});

it('allows sign-in in read-only mode only when switched on', () => {
  const r = { method: 'POST', url: '/Users/AuthenticateByName' };
  expect(decide(r, LOCKED).allowed).toBe(false);
  expect(decide(r, { ...LOCKED, allowSignIn: true }).allowed).toBe(true);
});
