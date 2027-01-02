import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JellyfinClient, ReadOnlyViolation, UnreviewedServerVersion } from '@jellymind/jellyfin';
import type { JellyfinConfig } from '@jellymind/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertMock, LIBRARY, MOCK_API_KEY, MOCK_USER, MockJellyfin, MOVIES_LIBRARY, SHOWS_LIBRARY } from '../src/index.ts';

let mock: MockJellyfin;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
  await assertMock(mock.url);
});
afterEach(() => mock.stop());

const client = (over: Partial<JellyfinConfig> = {}) =>
  new JellyfinClient(
    {
      url: mock.url, apiKey: MOCK_API_KEY, username: 'demo', readOnly: true, allowTranscode: false,
      allowSignIn: false, ...over,
    },
    { deviceId: 'test', deviceName: 'test', version: '0' },
  );
const writable = async () => {
  const c = client({ readOnly: false });
  await c.connect();
  await c.libraries();
  return c;
};
const item = (name: string) => {
  const found = LIBRARY.find((i) => i.Name === name);
  if (!found) throw new Error(name);
  return found;
};
const at = (name: string, fraction: number) => {
  const i = item(name);
  return { ItemId: i.Id, PositionTicks: Math.floor((i.RunTimeTicks ?? 0) * fraction) };
};

describe('read-only client', () => {
  it('reads libraries, items, genres and resume', async () => {
    const c = client();
    await c.connect();
    expect((await c.libraries()).map((l) => l.name)).toEqual(['Movies', 'Shows', 'Collections']);
    expect((await c.items({ libraryId: MOVIES_LIBRARY, types: ['Movie'], limit: 3 })).total).toBe(18);
    expect((await c.items({ libraryId: MOVIES_LIBRARY, types: ['Movie'], genres: ['Comedy'] })).items).toHaveLength(4);
    expect(await c.genres(MOVIES_LIBRARY)).toContain('Sci-fi');
    expect(await c.resume(MOVIES_LIBRARY, ['Movie'])).toEqual([]);
    expect(mock.writes).toEqual([]);
  });

  it('stops every write before it leaves the process', async () => {
    const c = client();
    await c.connect();
    const before = mock.requests.length;
    const { Id } = item('Night Ferry');
    for (const attempt of [
      () => c.signIn('demo', 'demo'),
      () => c.quickConnectStart(),
      () => c.reportStart({ ItemId: Id }),
      () => c.reportProgress({ ItemId: Id }),
      () => c.reportStopped({ ItemId: Id }),
      () => c.setPlayed(Id, true),
      () => c.setPlayed(Id, false),
      () => c.setFavourite(Id, true),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(ReadOnlyViolation);
    }
    expect(mock.requests.length).toBe(before);
    expect(c.log.filter((l) => !l.allowed)).toHaveLength(8);
  });

  it('refuses a stream URL for an item it has not vetted', () => {
    expect(() => client().directPlayUrl(item('Night Ferry').Id, item('Night Ferry').Id)).toThrow(ReadOnlyViolation);
  });
});

describe('writes against the mock', () => {
  it('signs in with a password', async () => {
    const c = client({ readOnly: false, apiKey: undefined });
    await expect(c.signIn(MOCK_USER.username, 'wrong')).rejects.toThrow('401');
    await c.signIn(MOCK_USER.username, MOCK_USER.password);
    expect((await c.libraries()).length).toBe(3);
  });

  it('signs in with Quick Connect', async () => {
    const c = client({ readOnly: false, apiKey: undefined });
    const { code, secret } = await c.quickConnectStart();
    expect(await c.quickConnectApproved(secret)).toBe(false);
    mock.approveQuickConnect(code);
    expect(await c.quickConnectApproved(secret)).toBe(true);
    await c.quickConnectFinish(secret);
    expect((await c.libraries()).length).toBe(3);
  });

  it('moves a movie through Finish watching', async () => {
    const c = await writable();
    await c.reportStart({ ItemId: item('Night Ferry').Id });
    await c.reportProgress(at('Night Ferry', 0.4));
    const [row] = await c.resume(MOVIES_LIBRARY, ['Movie']);
    expect(row?.Name).toBe('Night Ferry');
    expect(row?.UserData?.PlayedPercentage).toBeCloseTo(40, 0);
    await c.reportStopped(at('Night Ferry', 0.95));
    expect(await c.resume(MOVIES_LIBRARY, ['Movie'])).toEqual([]);
    expect((await c.itemsById([item('Night Ferry').Id]))[0]?.UserData?.Played).toBe(true);
    expect(mock.writes.map((r) => r.route)).toEqual([
      'POST /Sessions/Playing', 'POST /Sessions/Playing/Progress', 'POST /Sessions/Playing/Stopped',
    ]);
  });

  it('offers the next episode once one is watched', async () => {
    const c = await writable();
    expect(await c.nextUp(SHOWS_LIBRARY)).toEqual([]);
    await c.setPlayed(item('Arrival').Id, true);
    expect((await c.nextUp(SHOWS_LIBRARY)).map((e) => e.Name)).toEqual(['The Quarry']);
    await c.setPlayed(item('Arrival').Id, false);
    expect(await c.nextUp(SHOWS_LIBRARY)).toEqual([]);
  });

  it('saves a favourite that the favourites query then returns', async () => {
    const c = await writable();
    await c.setFavourite(item('Low Tide').Id, true);
    const page = await c.items({ libraryId: MOVIES_LIBRARY, types: ['Movie'], favourite: true });
    expect(page.items.map((i) => i.Name)).toEqual(['Low Tide']);
  });

  it('sets and clears a favourite', async () => {
    const c = await writable();
    expect((await c.setFavourite(item('Low Tide').Id, true)).IsFavorite).toBe(true);
    expect((await c.setFavourite(item('Low Tide').Id, false)).IsFavorite).toBe(false);
  });
});

describe('collections and playlists', () => {
  it('lists and opens collections with reads only', async () => {
    const c = client();
    await c.connect();
    const library = (await c.libraries()).find((l) => l.type === 'boxsets');
    const [first] = await c.children(library?.id ?? '');
    expect(first?.Name).toBe('Lost at Sea');
    expect((await c.children(first?.Id ?? '')).map((i) => i.Name)).toEqual(['Night Ferry', 'Low Tide', 'Cold Pier', 'Glass Harbor']);
    expect(mock.writes).toEqual([]);
  });
  it('lists only the playlists this user may open, in their own order', async () => {
    const c = client();
    await c.connect();
    const lists = await c.playlists();
    expect(lists?.map((p) => p.Name)).toEqual(['Friday Night [Smart]']);
    expect((await c.playlistItems(lists?.[0]?.Id ?? ''))?.map((i) => i.Name)).toEqual(['Late Shift', 'Arrival', 'Icebound', 'Spare Keys']);
  });
  it('does not try to list playlists with a user token', async () => {
    const c = client({ readOnly: false, apiKey: undefined });
    await c.signIn(MOCK_USER.username, MOCK_USER.password);
    const before = mock.requests.length;
    expect(await c.playlists()).toBeUndefined();
    expect(mock.requests.length).toBe(before);
  });
  it('lists playlists with an API key beside a sign-in, and uses the key for nothing else', async () => {
    const c = client({ readOnly: false, apiKey: undefined });
    await c.signIn(MOCK_USER.username, MOCK_USER.password);
    expect(await c.useApiKey('wrong')).toBe(false);
    expect(await c.useApiKey(c.accessToken)).toBe(false);
    expect(await c.playlists()).toBeUndefined();
    expect(await c.useApiKey(MOCK_API_KEY)).toBe(true);
    expect((await c.playlists())?.map((p) => p.Name)).toEqual(['Friday Night [Smart]']);
    expect(c.accessToken).not.toBe(MOCK_API_KEY);
    expect(c.usesApiKey).toBe(false);
    await c.useApiKey(undefined);
    expect(await c.playlists()).toBeUndefined();
  });
  it('makes, changes and deletes lists, and never deletes anything else', async () => {
    const c = client({ readOnly: false, apiKey: undefined });
    await c.signIn(MOCK_USER.username, MOCK_USER.password);
    await c.libraries();
    const [a, b, d] = [1, 2, 3].map((n) => LIBRARY[n]?.Id ?? '') as [string, string, string];
    const id = await c.createPlaylist('Mine', [a, b]);
    await c.addToPlaylist(id, [d]);
    await c.removeFromPlaylist(id, [a]);
    await c.updatePlaylist(id, { ids: [d, b] });
    await c.updatePlaylist(id, { name: 'Ours' });
    expect((await c.playlistItems(id))?.map((i) => i.Id)).toEqual([d, b]);
    expect(mock.contents('Ours')).toHaveLength(2);
    const box = await c.createCollection('Box', [a]);
    await c.addToCollection(box, [b]);
    await c.removeFromCollection(box, [a]);
    expect((await c.children(box)).map((i) => i.Id)).toEqual([b]);
    await expect(c.deletePlaylist(box)).rejects.toThrow('not a playlist');
    await c.itemsById([a]);
    await expect(c.deletePlaylist(a)).rejects.toThrow('not a playlist');
    await c.deletePlaylist(id);
    expect(mock.contents('Ours')).toBeUndefined();
  });
  it('does not let a user token through as if it were an API key', async () => {
    const signedIn = client({ readOnly: false, apiKey: undefined });
    await signedIn.signIn(MOCK_USER.username, MOCK_USER.password);
    const c = client({ apiKey: signedIn.accessToken });
    await c.connect();
    expect(await c.playlists()).toBeUndefined();
    expect((await c.libraries()).length).toBe(3);
  });
});

describe('spec validation', () => {
  const send = (path: string, body?: unknown) =>
    fetch(mock.url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `MediaBrowser Token="${MOCK_API_KEY}"`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => r.status);

  it.each([
    ['a wrong type', '/Sessions/Playing', { ItemId: 'x', PositionTicks: 'soon' }],
    ['a misspelt field', '/Sessions/Playing', { ItemID: item('Low Tide').Id }],
  ])('rejects %s', async (_, path, body) => expect(await send(path, body)).toBe(400));
  it('rejects an unknown query parameter', async () => expect(await send('/Items?parentID2=1')).toBe(400));
  it('sends a route elsewhere when it is told to', async () => {
    mock.elsewhere.set('GET /Items', 'http://127.0.0.1:1');
    const response = await fetch(`${mock.url}/Items?limit=1`, { redirect: 'manual' });
    expect([response.status, response.headers.get('location')]).toEqual([307, 'http://127.0.0.1:1/Items?limit=1']);
    mock.elsewhere.clear();
  });
  it('rejects a route that does not exist', async () => expect(await send('/Movies/Everything')).toBe(404));
});

describe('refusing other servers', () => {
  const withServer = async (version: string, run: (url: string) => Promise<void>) => {
    const s = createServer((_, res) => res.end(JSON.stringify({ ProductName: 'Jellyfin Server', Version: version })));
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    try {
      await run(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    } finally {
      s.close();
    }
  };
  it('will not write to a non-loopback address', () =>
    expect(assertMock('http://192.0.2.1:8096')).rejects.toThrow('loopback'));
  it('will not write to a real Jellyfin on loopback', () =>
    withServer('12.4.0', (url) => expect(assertMock(url)).rejects.toThrow('not the mock')));
  it('will not connect to a server version the policy was not reviewed for', () =>
    withServer('12.5.0', (url) => expect(client({ url }).connect()).rejects.toBeInstanceOf(UnreviewedServerVersion)));
});
