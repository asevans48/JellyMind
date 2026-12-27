import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SPEC_VERSION } from '@jellymind/jellyfin/spec';
import { LIBRARY, MOVIES_LIBRARY, SHOWS_LIBRARY, USER_ID, type MockItem, type UserData } from './library.ts';
import { checkRequest, checkResponse, matchOperation } from './validate.ts';

export const MOCK_PRODUCT = 'JellyMind Mock Jellyfin';
export const MOCK_USER = { username: 'demo', password: 'demo' };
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

interface Reply {
  status: number;
  body?: unknown;
}
interface Context {
  params: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
}
type Handler = (ctx: Context) => Reply;

const plain = (id: unknown) => String(id ?? '').replaceAll('-', '').toLowerCase();
const PUBLIC = new Set([
  'GET /System/Info/Public', 'GET /QuickConnect/Enabled', 'POST /Users/AuthenticateByName',
  'POST /QuickConnect/Initiate', 'GET /QuickConnect/Connect', 'POST /Users/AuthenticateWithQuickConnect',
]);

/** Stands in for Jellyfin wherever JellyMind writes. State lives in memory and starts empty. */
export class MockJellyfin {
  /** Every request that reached a route, in order. */
  readonly requests: RecordedRequest[] = [];
  readonly #tokens = new Set([MOCK_API_KEY]);
  readonly #userData = new Map<string, UserData>();
  readonly #quickConnect = new Map<string, { code: string; approved: boolean }>();
  #server: Server | undefined;
  url = '';

  async start(port = 0): Promise<this> {
    this.#server = createServer((req, res) => {
      void this.#respond(req).then(({ status, body }) => {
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

      const handler = this.#routes[route];
      if (!handler) return problem(501, `${route} is not implemented by the mock`);
      const reply = handler({
        params: matched.params, query: url.searchParams, body: (body ?? {}) as Record<string, unknown>,
      });
      if (reply.status < 400) {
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

  #dto(item: MockItem): Record<string, unknown> {
    const { libraryId: _, ...fields } = item;
    const d = this.#data(item.Id);
    const pct = item.RunTimeTicks ? (100 * d.PlaybackPositionTicks) / item.RunTimeTicks : 0;
    return {
      ...fields,
      MediaType: item.Type === 'Series' ? 'Unknown' : 'Video',
      UserData: { ...d, Key: item.Id, ItemId: item.Id, ...(pct > 0 ? { PlayedPercentage: pct } : {}) },
    };
  }

  #page(items: MockItem[], query: URLSearchParams): Reply {
    const start = Number(query.get('startIndex') ?? 0);
    const limit = Number(query.get('limit') ?? items.length);
    return {
      status: 200,
      body: {
        Items: items.slice(start, start + limit).map((i) => this.#dto(i)),
        TotalRecordCount: items.length,
        StartIndex: start,
      },
    };
  }

  #filter(query: URLSearchParams): MockItem[] {
    const list = (name: string, split = ',') => query.getAll(name).flatMap((v) => v.split(split)).filter(Boolean);
    const ids = list('ids').map(plain);
    const types = list('includeItemTypes');
    const genres = list('genres', '|');
    const parent = plain(query.get('parentId'));
    return LIBRARY.filter(
      (i) =>
        (!ids.length || ids.includes(i.Id)) &&
        (!types.length || types.includes(i.Type)) &&
        (!genres.length || genres.some((g) => i.Genres?.includes(g))) &&
        (!parent || i.libraryId === parent || i.SeriesId === parent),
    );
  }

  #item(itemId: unknown): MockItem | undefined {
    return LIBRARY.find((i) => i.Id === plain(itemId));
  }

  #signedIn(): Reply {
    const token = randomBytes(16).toString('hex');
    this.#tokens.add(token);
    return { status: 200, body: { User: this.#user(), AccessToken: token, ServerId: 'mock' } };
  }
  #user() {
    return { Name: MOCK_USER.username, Id: USER_ID, HasPassword: true };
  }

  /** Apply a playback position the way Jellyfin's resume rules do. */
  #position(body: Record<string, unknown>, stopped: boolean): Reply {
    const item = this.#item(body['ItemId']);
    if (!item?.RunTimeTicks) return { status: 204 };
    const d = this.#data(item.Id);
    const ticks = Number(body['PositionTicks'] ?? 0);
    const pct = (100 * ticks) / item.RunTimeTicks;
    d.LastPlayedDate = new Date().toISOString();
    if (pct < RESUME.minPct || item.RunTimeTicks < RESUME.minDurationSeconds * TICKS_PER_SECOND) {
      d.PlaybackPositionTicks = 0;
    } else if (pct > RESUME.maxPct) {
      d.PlaybackPositionTicks = stopped ? 0 : ticks;
      d.Played ||= stopped;
    } else {
      d.PlaybackPositionTicks = ticks;
    }
    return { status: 204 };
  }

  #change(params: Record<string, string>, apply: (d: UserData) => void): Reply {
    const item = this.#item(params['itemId']);
    if (!item) return { status: 404 };
    const d = this.#data(item.Id);
    apply(d);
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
    'GET /Users': () => ({ status: 200, body: [this.#user()] }),
    'GET /Users/Me': () => ({ status: 200, body: this.#user() }),
    'GET /Library/VirtualFolders': () => ({
      status: 200,
      body: [
        { Name: 'Movies', ItemId: MOVIES_LIBRARY, CollectionType: 'movies', Locations: [] },
        { Name: 'Shows', ItemId: SHOWS_LIBRARY, CollectionType: 'tvshows', Locations: [] },
      ],
    }),
    'GET /Items': ({ query }) => this.#page(this.#filter(query), query),
    'GET /UserItems/Resume': ({ query }) =>
      this.#page(
        this.#filter(query)
          .filter((i) => this.#data(i.Id).PlaybackPositionTicks > 0)
          .toSorted((a, b) => (this.#data(b.Id).LastPlayedDate ?? '').localeCompare(this.#data(a.Id).LastPlayedDate ?? '')),
        query,
      ),
    'GET /Shows/NextUp': ({ query }) => {
      const episodes = LIBRARY.filter((i) => i.Type === 'Episode');
      const next = [...Map.groupBy(episodes, (e) => e.SeriesId).values()].flatMap((list) => {
        const last = list.findLastIndex((e) => this.#data(e.Id).Played);
        const following = last >= 0 ? list[last + 1] : undefined;
        return following ? [following] : [];
      });
      return this.#page(next, query);
    },
    'GET /Genres': ({ query }) => {
      const names = [...new Set(this.#filter(query).flatMap((i) => i.Genres ?? []))].toSorted();
      return {
        status: 200,
        body: {
          Items: names.map((Name, i) => ({ Name, Id: (0x9000 + i).toString(16).padStart(32, '0'), Type: 'Genre' })),
          TotalRecordCount: names.length,
          StartIndex: 0,
        },
      };
    },
    'POST /Users/AuthenticateByName': ({ body }) =>
      body['Username'] === MOCK_USER.username && body['Pw'] === MOCK_USER.password
        ? this.#signedIn()
        : { status: 401 },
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
      }),
    'DELETE /UserPlayedItems/{itemId}': ({ params }) =>
      this.#change(params, (d) => Object.assign(d, { Played: false, PlayCount: 0, PlaybackPositionTicks: 0 })),
    'POST /UserFavoriteItems/{itemId}': ({ params }) => this.#change(params, (d) => void (d.IsFavorite = true)),
    'DELETE /UserFavoriteItems/{itemId}': ({ params }) => this.#change(params, (d) => void (d.IsFavorite = false)),
  };

  #quickConnectState(secret: string) {
    const q = this.#quickConnect.get(secret);
    return {
      Authenticated: q?.approved ?? false, Secret: secret, Code: q?.code ?? '', DeviceId: 'mock',
      DeviceName: 'mock', AppName: 'JellyMind', AppVersion: '0', DateAdded: new Date().toISOString(),
    };
  }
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
