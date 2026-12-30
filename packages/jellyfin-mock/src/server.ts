import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SPEC_VERSION } from '@jellymind/jellyfin/spec';
import { createReadStream, statSync } from 'node:fs';
import { artwork } from './artwork.ts';
import {
  COLLECTIONS_LIBRARY, LIBRARY, LISTS, MOVIES_LIBRARY, PLAYLISTS_FOLDER, CHILD_USER_ID, OTHER_USER_ID, RESTRICTED, SHOWS_LIBRARY, USER_ID,
  type MockItem, type MockList, type MockUser, type UserData,
} from './library.ts';
import { checkRequest, checkResponse, matchOperation } from './validate.ts';

export const MOCK_PRODUCT = 'JellyMind Mock Jellyfin';
export const MOCK_USER = { username: 'demo', password: 'demo' };
/** May not see the titles in RESTRICTED. */
export const MOCK_CHILD = { username: 'child', password: 'child' };
/** Sees everything, like the first one. */
export const MOCK_OTHER = { username: 'other', password: 'other' };
/** Accepted like an API key made by hand, for tests that do not sign in. */
export const MOCK_API_KEY = 'mock-api-key';

/** Jellyfin's default resume settings. */
const RESUME = { minPct: 5, maxPct: 90, minDurationSeconds: 300 };
const TICKS_PER_SECOND = 10_000_000;

export interface RecordedRequest {
  method: string;
  route: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

/** A real media file that every title plays, for playback tests. */
export interface MockMedia {
  file: string;
  container: string;
  seconds: number;
  streams: Record<string, unknown>[];
}

interface Reply {
  status: number;
  body?: unknown;
  /** Sent as it is, and not checked against the spec. */
  raw?: { type: string; data?: string; file?: string };
}
interface Context {
  /** Undefined for an API key, as on the real server. */
  tokenUser: string | undefined;
  params: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
}
type Handler = (ctx: Context) => Reply;

const split = (ids: string | null) => (ids ?? '').split(',').filter(Boolean).map(plain);
const plain = (id: unknown) => String(id ?? '').replaceAll('-', '').toLowerCase();
const PUBLIC = new Set([
  'GET /System/Info/Public', 'GET /QuickConnect/Enabled', 'POST /Users/AuthenticateByName',
  'POST /QuickConnect/Initiate', 'GET /QuickConnect/Connect', 'GET /Items/{itemId}/Images/{imageType}', 'POST /Users/AuthenticateWithQuickConnect',
]);

/** The server leaves these out unless `fields` names them. */
const ASK_FOR = new Set(['Overview', 'Genres', 'People', 'Tags', 'Studios', 'DateCreated', 'Etag', 'MediaSources']);
const NOTHING: ReadonlySet<string> = new Set();
const USERS: readonly MockUser[] = [
  { id: USER_ID, ...MOCK_USER, hidden: NOTHING }, { id: CHILD_USER_ID, ...MOCK_CHILD, hidden: RESTRICTED }, { id: OTHER_USER_ID, ...MOCK_OTHER, hidden: NOTHING },
];
export interface MockOptions {
  media?: MockMedia;
  /** Instead of the small library. Nothing is added to these, such as people. */
  library?: { titles: MockItem[]; lists: MockList[] };
  /** Beside the usual three. */
  users?: readonly MockUser[];
}

/** Stands in for Jellyfin wherever JellyMind writes. State lives in memory and starts empty. */
export class MockJellyfin {
  /** Can be changed, as on a real server. It does not tell anyone. */
  readonly titles: MockItem[];
  /** Ids of users. Can be changed, as on a real server. */
  readonly administrators = new Set<string>();
  /** Every request that reached a route, in order. */
  readonly requests: RecordedRequest[] = [];
  /** To the user behind it. An API key has none. */
  readonly #tokens = new Map<string, string | undefined>([[MOCK_API_KEY, undefined]]);
  readonly #userData = new Map<string, UserData>();
  readonly #quickConnect = new Map<string, { code: string; approved: boolean }>();
  /** Can be changed, as on a real server. */
  #allLists: MockList[];
  readonly #people: typeof PEOPLE;
  readonly #users: ReadonlyMap<string, MockUser>;
  readonly #media: MockMedia | undefined;
  #server: Server | undefined;
  url = '';

  constructor({ media, library, users = [] }: MockOptions = {}) {
    this.#media = media;
    this.titles = library?.titles ?? structuredClone([...LIBRARY]);
    this.#allLists = library?.lists ?? structuredClone([...LISTS]);
    this.#people = library ? [] : PEOPLE;
    this.#users = new Map([...USERS, ...users].map((u) => [u.id, u]));
  }
  #sees(user: string | undefined, i: MockItem): boolean {
    const hidden = user && this.#users.get(user)?.hidden;
    return !hidden || !(hidden.has(i.Id) || (i.SeriesId !== undefined && hidden.has(i.SeriesId)));
  }

  async start(port = 0): Promise<this> {
    this.#server = createServer((req, res) => {
      void this.#respond(req).then(({ status, body, raw }) => {
        if (raw?.file) return sendFile(raw.file, raw.type, req.headers.range, res);
        if (raw) return void res.writeHead(status, { 'Content-Type': raw.type }).end(raw.data);
        res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' });
        res.end(body === undefined ? undefined : JSON.stringify(body));
      });
    });
    // Loopback only, so nothing on the network can mistake this for a real server.
    await new Promise<void>((resolve, reject) => {
      this.#server?.once('error', reject).listen(port, '127.0.0.1', resolve);
    });
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }

  /** What the user would do in their own Jellyfin app to approve a Quick Connect code. */
  approveQuickConnect(code: string): void {
    const entry = [...this.#quickConnect.values()].find((q) => q.code === code);
    if (!entry) throw new Error(`No pending Quick Connect code ${code}`);
    entry.approved = true;
  }

  /** The titles in a list, by its name. Undefined when there is none. */
  contents(name: string): string[] | undefined {
    return this.#allLists.find((l) => l.Name === name)?.items.map((i) => this.#item(i)?.Name ?? '?');
  }

  /** The requests that would have changed a real server. */
  get writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== 'GET');
  }

  async #respond(req: IncomingMessage): Promise<Reply> {
    const problem = (status: number, detail: string | string[]): Reply => ({ status, body: { mock: true, detail } });
    try {
      const url = new URL(req.url ?? '/', this.url);
      const method = req.method ?? 'GET';
      const matched = matchOperation(method, url.pathname);
      if (!matched) return problem(404, `${method} ${url.pathname} is not in the Jellyfin ${SPEC_VERSION} spec`);

      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const text = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        return problem(400, 'body is not JSON');
      }

      const route = `${method} ${matched.template}`;
      this.requests.push({ method, route, path: url.pathname, query: Object.fromEntries(url.searchParams), body });

      const token = /Token="([^"]*)"/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (!PUBLIC.has(route) && !this.#tokens.has(token)) return { status: 401 };

      const invalid = checkRequest(matched.op, url.searchParams, body);
      if (invalid.length) return problem(400, invalid);

      const [tokenUser, asked] = [this.#tokens.get(token), plain(url.searchParams.get('userId'))];
      // Only an administrator's token may read as somebody else.
      if (tokenUser && asked && asked !== tokenUser && tokenUser !== USER_ID) return { status: 403 };
      const handler = this.#routes[route];
      if (!handler) return problem(501, `${route} is not implemented by the mock`);
      const reply = handler({
        tokenUser: this.#tokens.get(token), params: matched.params, query: url.searchParams, body: (body ?? {}) as Record<string, unknown>,
      });
      if (reply.status < 400 && !reply.raw) {
        const wrong = checkResponse(matched.op, reply.status, reply.body);
        if (wrong.length) return problem(500, wrong.map((w) => `mock reply breaks the spec: ${w}`));
      }
      return reply;
    } catch (e) {
      return problem(500, e instanceof Error ? e.message : String(e));
    }
  }

  #data(itemId: string): UserData {
    let d = this.#userData.get(itemId);
    if (!d) this.#userData.set(itemId, (d = { PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false }));
    return d;
  }

  /** With `query`, only what was asked for, as the real server answers. The small library is always sent in full, since tests look at it. */
  #dto(item: MockItem, query?: URLSearchParams): Record<string, unknown> {
    const { libraryId: _, ...fields } = item;
    if (query && !this.#people.length) {
      const asked = new Set(query.getAll('fields').flatMap((f) => f.split(',')));
      const user = query.get('enableUserData') !== 'false';
      const all = this.#dto(item);
      return Object.fromEntries(Object.entries(all).filter(([k]) => (k === 'UserData' ? user : !ASK_FOR.has(k) || asked.has(k))));
    }
    const d = this.#data(item.Id);
    const ticks = this.#ticks(item);
    const pct = ticks ? (100 * d.PlaybackPositionTicks) / ticks : 0;
    const episodes = item.Type === 'Series' ? this.titles.filter((i) => i.SeriesId === item.Id) : [];
    const unwatched = episodes.filter((e) => !this.#data(e.Id).Played).length;
    const played = item.Type === 'Series' ? { Played: unwatched === 0, UnplayedItemCount: unwatched } : {};
    return {
      ...fields,
      Etag: createHash('md5').update(JSON.stringify(item)).digest('hex'),
      ...(ticks ? { RunTimeTicks: ticks } : {}),
      ...art(item.Id),
      ...(item.SeriesId ? { SeriesPrimaryImageTag: 'art' } : { People: [...(item.People ?? []), ...this.#people], Studios: [{ Name: 'Invented Pictures' }] }),
      ...(this.#media && item.Type !== 'Series' ? { MediaSources: [this.#source(item, this.#media)] } : {}),
      MediaType: item.Type === 'Series' ? 'Unknown' : 'Video',
      UserData: { ...d, ...played, Key: item.Id, ItemId: item.Id, ...(pct > 0 ? { PlayedPercentage: pct } : {}) },
    };
  }

  #ticks(item: MockItem): number | undefined {
    return item.RunTimeTicks && this.#media ? this.#media.seconds * TICKS_PER_SECOND : item.RunTimeTicks;
  }

  #source(item: MockItem, media: MockMedia) {
    return {
      Id: item.Id, Name: item.Name, Protocol: 'File', Path: `/media/${item.Id}.${media.container}`, IsRemote: false,
      VideoType: 'VideoFile', Container: media.container, RunTimeTicks: media.seconds * TICKS_PER_SECOND,
      MediaStreams: media.streams,
    };
  }

  #list(l: MockList): Record<string, unknown> {
    return {
      Id: l.Id, Name: l.Name, Type: l.Type, ChildCount: l.items.length, ...art(l.Id),
      UserData: { PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false, Key: l.Id, ItemId: l.Id },
    };
  }
  #lists(lists: MockList[]): Reply {
    return { status: 200, body: { Items: lists.map((l) => this.#list(l)), TotalRecordCount: lists.length, StartIndex: 0 } };
  }
  /** As on the real server, a series put in a playlist becomes its episodes. */
  #expand(ids: string[]): string[] {
    return ids.flatMap((i) => (this.#item(i)?.Type === 'Series' ? this.titles.filter((e) => e.SeriesId === plain(i)).map((e) => e.Id) : [plain(i)]));
  }
  #make(Name: string, Type: MockList['Type'], ids: string[], owner?: string): string {
    const Id = randomBytes(16).toString('hex');
    this.#allLists.push({ Id, Name, Type, items: Type === 'Playlist' ? this.#expand(ids) : ids.map(plain), ...(owner ? { owner } : {}) });
    return Id;
  }
  #editList(id: string | undefined, type: MockList['Type'], user: string | undefined, change: (l: MockList) => void): Reply {
    const list = this.#allLists.find((l) => l.Id === plain(id) && l.Type === type);
    if (!list) return { status: 404 };
    if (type === 'Playlist' ? list.owner !== user : user === CHILD_USER_ID) return { status: 403 };
    change(list);
    return { status: 204 };
  }
  #members(l: MockList, user: string | undefined): MockItem[] {
    return l.items.flatMap((i) => this.#item(i) ?? []).filter((i) => this.#sees(user, i));
  }

  #page(items: MockItem[], query: URLSearchParams): Reply {
    const start = Number(query.get('startIndex') ?? 0);
    const limit = Number(query.get('limit') ?? items.length);
    return {
      status: 200,
      body: {
        Items: items.slice(start, start + limit).map((i) => this.#dto(i, query)),
        TotalRecordCount: items.length,
        StartIndex: start,
      },
    };
  }

  #filter(query: URLSearchParams, user: string | undefined): MockItem[] {
    const list = (name: string, by = ',') => query.getAll(name).flatMap((v) => v.split(by)).filter(Boolean);
    const ids = list('ids').map(plain);
    const types = list('includeItemTypes');
    const genres = list('genres', '|');
    const parent = plain(query.get('parentId'));
    return this.titles.filter(
      (i) =>
        this.#sees(user, i) && (!ids.length || ids.includes(i.Id)) &&
        (!types.length || types.includes(i.Type)) &&
        (!genres.length || genres.some((g) => i.Genres?.includes(g))) &&
        (!query.has('isFavorite') || String(this.#data(i.Id).IsFavorite) === query.get('isFavorite')) &&
        (!parent || i.libraryId === parent || i.SeriesId === parent),
    );
  }

  #item(itemId: unknown): MockItem | undefined {
    return this.titles.find((i) => i.Id === plain(itemId));
  }

  #signedIn(id = USER_ID): Reply {
    const token = randomBytes(16).toString('hex');
    this.#tokens.set(token, id);
    return { status: 200, body: { User: this.#user(id), AccessToken: token, ServerId: 'mock' } };
  }
  #user(id = USER_ID) {
    return { Name: this.#users.get(id)?.username, Id: id, HasPassword: true, Policy: { IsAdministrator: this.administrators.has(id), AuthenticationProviderId: 'mock', PasswordResetProviderId: 'mock' } };
  }

  /** Apply a playback position the way Jellyfin's resume rules do. */
  #position(body: Record<string, unknown>, stopped: boolean): Reply {
    const item = this.#item(body['ItemId']);
    const total = item && this.#ticks(item);
    if (!item || !total) return { status: 204 };
    const d = this.#data(item.Id);
    const ticks = Number(body['PositionTicks'] ?? 0);
    const pct = (100 * ticks) / total;
    d.LastPlayedDate = new Date().toISOString();
    if (pct < RESUME.minPct || total < RESUME.minDurationSeconds * TICKS_PER_SECOND) {
      d.PlaybackPositionTicks = 0;
    } else if (pct > RESUME.maxPct) {
      d.PlaybackPositionTicks = stopped ? 0 : ticks;
      d.Played ||= stopped;
    } else {
      d.PlaybackPositionTicks = ticks;
    }
    return { status: 204 };
  }

  #change(params: Record<string, string>, apply: (d: UserData) => void, cascade = false): Reply {
    const item = this.#item(params['itemId']);
    if (!item) return { status: 404 };
    const d = this.#data(item.Id);
    apply(d);
    // As on the real server, marking a series marks its episodes. Favourites stay on the series.
    if (cascade) for (const e of this.titles.filter((i) => i.SeriesId === item.Id)) apply(this.#data(e.Id));
    return { status: 200, body: { ...d, Key: item.Id, ItemId: item.Id } };
  }

  readonly #routes: Record<string, Handler> = {
    'GET /System/Info/Public': () => ({
      status: 200,
      body: {
        LocalAddress: this.url, ServerName: 'Mock', Version: SPEC_VERSION, ProductName: MOCK_PRODUCT,
        Id: 'mock', StartupWizardCompleted: true,
      },
    }),
    'GET /Users': () => ({ status: 200, body: [...this.#users.keys()].map((id) => this.#user(id)) }),
    'GET /Users/Me': ({ tokenUser }) => (tokenUser ? { status: 200, body: this.#user(tokenUser) } : { status: 400 }),
    'GET /Library/VirtualFolders': () => ({
      status: 200,
      body: [
        { Name: 'Movies', ItemId: MOVIES_LIBRARY, CollectionType: 'movies', Locations: [] },
        { Name: 'Shows', ItemId: SHOWS_LIBRARY, CollectionType: 'tvshows', Locations: [] },
        { Name: 'Collections', ItemId: COLLECTIONS_LIBRARY, CollectionType: 'boxsets', Locations: [] },
      ],
    }),
    'GET /Items': ({ query, tokenUser }) => {
      const parent = plain(query.get('parentId'));
      const user = plain(query.get('userId')) || tokenUser;
      // The real server turns these into queries that can write. Nothing may send them.
      if (/boxset|playlist/i.test(query.get('includeItemTypes') ?? '')) return { status: 418 };
      if (parent === PLAYLISTS_FOLDER) {
        return query.has('userId') || tokenUser ? { status: 418 } : this.#lists(this.#allLists.filter((l) => l.Type === 'Playlist'));
      }
      if (parent === COLLECTIONS_LIBRARY) return this.#lists(this.#allLists.filter((l) => l.Type === 'BoxSet'));
      const collection = this.#allLists.find((l) => l.Id === parent && l.Type === 'BoxSet');
      if (collection) return this.#page(this.#members(collection, user), query);
      if (!parent && !query.has('ids')) return { status: 200, body: this.#views(user) };
      const asked = new Set((query.get('ids') ?? '').split(',').map(plain));
      const lists = this.#allLists.filter((l) => asked.has(l.Id) && (!l.owner || l.owner === user));
      if (lists.length) return this.#lists(lists);
      return this.#page(this.#filter(query, user), query);
    },
    'GET /Library/MediaFolders': () => {
      const views = this.#views();
      views.Items.push({ Id: PLAYLISTS_FOLDER, Name: 'Playlists', Type: 'ManualPlaylistsFolder', CollectionType: 'playlists' });
      return { status: 200, body: views };
    },
    'GET /Playlists/{playlistId}/Items': ({ params, query, tokenUser }) => {
      const list = this.#allLists.find((l) => l.Id === plain(params['playlistId']) && l.Type === 'Playlist');
      if (!list) return { status: 404 };
      if (list.owner !== (tokenUser ?? plain(query.get('userId')))) return { status: 403 };
      return this.#page(this.#members(list, list.owner), query);
    },
    'POST /Playlists': ({ body, tokenUser }) => {
      const owner = tokenUser ?? plain(body['UserId']);
      return { status: 200, body: { Id: this.#make(String(body['Name']), 'Playlist', body['Ids'] as string[], owner) } };
    },
    'POST /Playlists/{playlistId}': ({ params, body, tokenUser }) =>
      this.#editList(params['playlistId'], 'Playlist', tokenUser, (l) => {
        if (body['Name']) l.Name = String(body['Name']);
        if (body['Ids']) l.items = (body['Ids'] as string[]).map(plain);
      }),
    'POST /Playlists/{playlistId}/Items': ({ params, query, tokenUser }) =>
      this.#editList(params['playlistId'], 'Playlist', tokenUser ?? plain(query.get('userId')), (l) => void l.items.push(...this.#expand(split(query.get('ids'))))),
    'DELETE /Playlists/{playlistId}/Items': ({ params, query, tokenUser }) =>
      this.#editList(params['playlistId'], 'Playlist', tokenUser ?? USER_ID, (l) => void (l.items = l.items.filter((i) => !split(query.get('entryIds')).includes(i)))),
    'POST /Collections': ({ query, tokenUser }) =>
      tokenUser === CHILD_USER_ID ? { status: 403 } : { status: 200, body: { Id: this.#make(query.get('name') ?? '', 'BoxSet', split(query.get('ids'))) } },
    'POST /Collections/{collectionId}/Items': ({ params, query, tokenUser }) =>
      this.#editList(params['collectionId'], 'BoxSet', tokenUser, (l) => void (l.items = [...new Set([...l.items, ...split(query.get('ids'))])])),
    'DELETE /Collections/{collectionId}/Items': ({ params, query, tokenUser }) =>
      this.#editList(params['collectionId'], 'BoxSet', tokenUser, (l) => void (l.items = l.items.filter((i) => !split(query.get('ids')).includes(i)))),
    'DELETE /Items/{itemId}': ({ params, tokenUser }) => {
      const list = this.#allLists.find((l) => l.Id === plain(params['itemId']));
      // The real server would delete files here. Nothing may ask for that.
      if (list?.Type !== 'Playlist') return { status: 500 };
      if (list.owner !== (tokenUser ?? USER_ID)) return { status: 401 };
      this.#allLists = this.#allLists.filter((l) => l !== list);
      return { status: 204 };
    },
    'GET /MediaSegments/{itemId}': ({ params }) => ({
      status: 200,
      body: {
        Items: this.#media
          ? [{ Id: params['itemId'], ItemId: params['itemId'], Type: 'Intro', StartTicks: 2 * TICKS_PER_SECOND, EndTicks: 8 * TICKS_PER_SECOND }]
          : [],
        TotalRecordCount: this.#media ? 1 : 0,
        StartIndex: 0,
      },
    }),
    'GET /Items/{itemId}/Images/{imageType}': ({ params }) => ({
      status: 200,
      raw: { type: 'image/svg+xml', data: artwork(plain(params['itemId']), params['imageType'] ?? '') },
    }),
    'GET /Videos/{itemId}/stream': () =>
      this.#media ? { status: 200, raw: { type: 'video/x-matroska', file: this.#media.file } } : { status: 404 },
    'GET /UserItems/Resume': ({ query, tokenUser }) =>
      this.#page(
        this.#filter(query, plain(query.get('userId')) || tokenUser)
          .filter((i) => this.#data(i.Id).PlaybackPositionTicks > 0)
          .toSorted((a, b) => (this.#data(b.Id).LastPlayedDate ?? '').localeCompare(this.#data(a.Id).LastPlayedDate ?? '')),
        query,
      ),
    'GET /Shows/NextUp': ({ query, tokenUser }) => {
      const user = plain(query.get('userId')) || tokenUser;
      const episodes = this.titles.filter((i) => i.Type === 'Episode' && this.#sees(user, i));
      const next = [...Map.groupBy(episodes, (e) => e.SeriesId).values()].flatMap((list) => {
        const last = list.findLastIndex((e) => this.#data(e.Id).Played);
        const following = last >= 0 ? list[last + 1] : undefined;
        return following ? [following] : [];
      });
      return this.#page(next, query);
    },
    'GET /Genres': ({ query, tokenUser }) => {
      const names = [...new Set(this.#filter(query, plain(query.get('userId')) || tokenUser).flatMap((i) => i.Genres ?? []))].toSorted();
      return {
        status: 200,
        body: {
          Items: names.map((Name, i) => ({ Name, Id: (0x9000 + i).toString(16).padStart(32, '0'), Type: 'Genre' })),
          TotalRecordCount: names.length,
          StartIndex: 0,
        },
      };
    },
    'POST /Users/AuthenticateByName': ({ body }) => {
      const id = [...this.#users.values()].find((u) => body['Username'] === u.username && body['Pw'] === u.password)?.id;
      return id ? this.#signedIn(id) : { status: 401 };
    },
    'GET /QuickConnect/Enabled': () => ({ status: 200, body: true }),
    'POST /QuickConnect/Initiate': () => {
      const secret = randomBytes(16).toString('hex');
      const code = String(100_000 + (randomBytes(4).readUInt32BE() % 900_000));
      this.#quickConnect.set(secret, { code, approved: false });
      return { status: 200, body: this.#quickConnectState(secret) };
    },
    'GET /QuickConnect/Connect': ({ query }) => {
      const secret = query.get('secret') ?? '';
      return this.#quickConnect.has(secret)
        ? { status: 200, body: this.#quickConnectState(secret) }
        : { status: 404 };
    },
    'POST /Users/AuthenticateWithQuickConnect': ({ body }) => {
      const secret = String(body['Secret']);
      if (!this.#quickConnect.get(secret)?.approved) return { status: 401 };
      this.#quickConnect.delete(secret);
      return this.#signedIn();
    },
    'POST /Sessions/Playing': ({ body }) => {
      const item = this.#item(body['ItemId']);
      if (item) {
        const d = this.#data(item.Id);
        d.PlayCount += 1;
        d.LastPlayedDate = new Date().toISOString();
      }
      return { status: 204 };
    },
    'POST /Sessions/Playing/Progress': ({ body }) => this.#position(body, false),
    'POST /Sessions/Playing/Stopped': ({ body }) => this.#position(body, true),
    'POST /UserPlayedItems/{itemId}': ({ params }) =>
      this.#change(params, (d) => {
        d.Played = true;
        d.PlayCount ||= 1;
        d.PlaybackPositionTicks = 0;
        d.LastPlayedDate = new Date().toISOString();
      }, true),
    'DELETE /UserPlayedItems/{itemId}': ({ params }) =>
      this.#change(params, (d) => {
        Object.assign(d, { Played: false, PlayCount: 0, PlaybackPositionTicks: 0 });
        delete d.LastPlayedDate;
      }, true),
    'POST /UserFavoriteItems/{itemId}': ({ params }) => this.#change(params, (d) => void (d.IsFavorite = true)),
    'DELETE /UserFavoriteItems/{itemId}': ({ params }) => this.#change(params, (d) => void (d.IsFavorite = false)),
  };

  #views(user?: string) {
    const folder = (Id: string, Name: string, CollectionType: string): Record<string, unknown> => ({
      Id, Name, CollectionType, Type: 'CollectionFolder',
    });
    const open = user && this.#users.get(user)?.libraries;
    return {
      Items: [
        folder(MOVIES_LIBRARY, 'Movies', 'movies'), folder(SHOWS_LIBRARY, 'Shows', 'tvshows'),
        folder(COLLECTIONS_LIBRARY, 'Collections', 'boxsets'),
      ].filter((l) => !open || open.includes(String(l['Id']))),
      TotalRecordCount: open ? open.length : 3,
      StartIndex: 0,
    };
  }

  #quickConnectState(secret: string) {
    const q = this.#quickConnect.get(secret);
    return {
      Authenticated: q?.approved ?? false, Secret: secret, Code: q?.code ?? '', DeviceId: 'mock',
      DeviceName: 'mock', AppName: 'JellyMind', AppVersion: '0', DateAdded: new Date().toISOString(),
    };
  }
}

/** Image fields as the server fills them in once artwork is stored locally. */
const art = (_id: string) => ({
  ImageTags: { Primary: 'art' }, BackdropImageTags: ['art'],
  ImageBlurHashes: { Primary: { art: 'L00000fQfQfQfQfQfQfQfQfQfQfQ' }, Backdrop: { art: 'L00000fQfQfQfQfQfQfQfQfQfQfQ' } },
});
const PEOPLE = ['Maren Lindqvist:Director', 'Tomas Halvorsen:Henrik', 'Nadia Kouri:Clara', 'Jonas Berg:Writer'].map((p, i) => {
  const [Name = '', Role = ''] = p.split(':');
  const Type = Role === 'Director' || Role === 'Writer' ? Role : 'Actor';
  return { Name, Role, Type, Id: (0x7000 + i).toString(16).padStart(32, '0') };
});

function sendFile(file: string, type: string, range: string | undefined, res: ServerResponse): void {
  const { size } = statSync(file);
  const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(range ?? '') ?? [];
  const start = Number(a ?? 0);
  const end = b ? Math.min(Number(b), size - 1) : size - 1;
  if (start >= size) return void res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
  res.writeHead(a ? 206 : 200, {
    'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(a ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  });
  createReadStream(file, { start, end }).pipe(res);
}

/**
 * Call before any test or tool that writes. Refuses every address except a running mock, so a
 * wrong setting can never point a write at a real server.
 */
export async function assertMock(url: string): Promise<void> {
  const { hostname } = new URL(url);
  if (hostname !== '127.0.0.1') throw new Error('Refusing to write: not a loopback address');
  const info = (await (await fetch(`${url}/System/Info/Public`)).json()) as { ProductName?: string };
  if (info.ProductName !== MOCK_PRODUCT) throw new Error('Refusing to write: that server is not the mock');
}
