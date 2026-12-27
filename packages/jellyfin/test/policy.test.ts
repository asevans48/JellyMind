import { describe, expect, it } from 'vitest';
import { decide, RULES, type Approvals, type PolicyMode } from '../src/policy.ts';
import { loadSpec } from '../src/spec.ts';

const ID = 'a'.repeat(32);
const LOCKED: PolicyMode = { readOnly: true, allowTranscode: false, allowSignIn: false };
const OPEN: PolicyMode = { readOnly: false, allowTranscode: true, allowSignIn: true };
const all: Approvals = { directPlay: () => true, image: () => true, scope: () => true, playlistsFolder: () => false, playlist: () => true, collection: () => true, hasCollections: () => true };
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
const QUERIES = ['', `?parentId=${ID}`, `?parentId=${ID}&tag=x`, `?userId=${ID}`, `?static=true&mediaSourceId=${ID}`, `?ids=${ID}`, `?ids=${ID}&userId=${ID}`, `?entryIds=${ID}`, `?name=x&ids=${ID}&isLocked=true`];
const BODIES = [{ AutoOpenLiveStream: false }, { Name: 'x' }];

const passing = (mode: PolicyMode) =>
  operations
    .filter((o) =>
      QUERIES.some((q) => BODIES.some((body) => decide({ method: o.method, url: fill(o.template) + q, body }, mode, all).allowed)),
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
      'GET /Library/MediaFolders',
      'GET /Library/VirtualFolders',
      'GET /MediaSegments/{itemId}',
      'GET /Playlists/{playlistId}/Items',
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
      'DELETE /Collections/{collectionId}/Items',
      // Playlists only. See below.
      'DELETE /Items/{itemId}',
      'DELETE /Playlists/{playlistId}/Items',
      'DELETE /UserFavoriteItems/{itemId}',
      'DELETE /UserItems/{itemId}/Rating',
      'DELETE /UserPlayedItems/{itemId}',
      'POST /Collections',
      'POST /Collections/{collectionId}/Items',
      'POST /Items/{itemId}/PlaybackInfo',
      'POST /Playlists',
      'POST /Playlists/{playlistId}',
      'POST /Playlists/{playlistId}/Items',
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

describe('changing lists', () => {
  const [PLAYLIST, COLLECTION, MOVIE] = ['b', 'c', 'd'].map((c) => c.repeat(32)) as [string, string, string];
  const seen: Approvals = { ...all, playlist: (id) => id === PLAYLIST, collection: (id) => id === COLLECTION };
  const send = (method: string, url: string, body?: unknown, approvals: Approvals | undefined = seen, mode = OPEN) => decide({ method, url, body }, mode, approvals).allowed;
  const NEW = { Name: 'x', Ids: [MOVIE], UserId: ID, MediaType: 'Video', Users: [], IsPublic: false };

  it('deletes playlists and nothing else', () => {
    expect(send('DELETE', `/Items/${PLAYLIST}`)).toBe(true);
    expect(send('DELETE', `/Items/${MOVIE}`)).toBe(false);
    expect(send('DELETE', `/Items/${COLLECTION}`)).toBe(false);
    expect(decide({ method: 'DELETE', url: `/Items/${PLAYLIST}` }, OPEN).allowed).toBe(false);
    expect(send('DELETE', `/Items?ids=${PLAYLIST}`)).toBe(false);
  });
  it.each([
    [true, 'a private playlist', 'POST', '/Playlists', NEW],
    [false, 'a public playlist', 'POST', '/Playlists', { ...NEW, IsPublic: true }],
    [false, 'a playlist shared with others', 'POST', '/Playlists', { ...NEW, Users: [{ UserId: ID }] }],
    [false, 'a playlist described in the address', 'POST', '/Playlists?name=x', NEW],
    [true, 'a new name', 'POST', `/Playlists/${PLAYLIST}`, { Name: 'y' }],
    [false, 'opening a playlist to all', 'POST', `/Playlists/${PLAYLIST}`, { IsPublic: true }],
    [false, 'renaming something else', 'POST', `/Playlists/${MOVIE}`, { Name: 'y' }],
    [false, 'adding to something else', 'POST', `/Playlists/${MOVIE}/Items?ids=${MOVIE}&userId=${ID}`, undefined],
    [false, 'adding what is not an id', 'POST', `/Collections/${COLLECTION}/Items?ids=x`, undefined],
    [false, 'a collection inside a folder', 'POST', `/Collections?name=x&ids=${MOVIE}&isLocked=true&parentId=${ID}`, undefined],
  ])('%s: %s', (ok, _, method, url, body) => expect(send(method, url, body)).toBe(ok));
  it('makes no collection where that would add a library', () => {
    expect(send('POST', `/Collections?name=x&ids=${MOVIE}&isLocked=true`, undefined, { ...seen, hasCollections: () => false })).toBe(false);
  });
  it('changes no list in read-only mode', () => {
    expect(send('POST', '/Playlists', NEW, seen, { ...LOCKED, allowSignIn: true })).toBe(false);
    expect(send('DELETE', `/Items/${PLAYLIST}`, undefined, seen, LOCKED)).toBe(false);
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
    ['view creation through a collection type', `/Items?parentId=${ID}&includeItemTypes=BoxSet`],
    ['view creation through a playlist type in another case', `/Items?parentId=${ID}&IncludeItemTypes=playlist`],
    ['view creation through a type given as a number', `/Items?parentId=${ID}&includeItemTypes=3`],
    ['an unreviewed search provider', `/Items?parentId=${ID}&searchTerm=x`],
    ['root listing with a filter', `/Items?userId=${ID}&isFavorite=true`],
    ['probe and refresh', `/Items/${ID}/PlaybackInfo`],
  ])('blocks %s', (_, url) => expect(get(url, all)).toBe(false));
});

describe('what a query may be scoped to', () => {
  const PLAYLISTS = 'b'.repeat(32);
  const some: Approvals = { ...all, scope: (id) => id === ID, playlistsFolder: (id) => id === PLAYLISTS };
  it.each([
    [true, 'a known library', `/Items?parentId=${ID}&userId=${ID}`],
    [false, 'an id never seen', `/Items?parentId=${'c'.repeat(32)}&userId=${ID}`],
    [false, 'resume in an id never seen', `/UserItems/Resume?parentId=${'c'.repeat(32)}`],
    [true, 'playlists without a user', `/Items?parentId=${PLAYLISTS}`],
    [false, 'playlists for a user', `/Items?parentId=${PLAYLISTS}&userId=${ID}`],
    [false, 'resume in the playlists folder', `/UserItems/Resume?parentId=${PLAYLISTS}`],
    [true, 'the libraries of a user', `/Items?userId=${ID}`],
    [false, 'a playlist with no user named', `/Playlists/${ID}/Items`],
  ])('%s: %s', (ok, _, url) => expect(get(url, some)).toBe(ok));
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
