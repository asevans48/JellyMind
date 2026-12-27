import { Jellyfin, type Api } from '@jellyfin/sdk';
import type {
  BaseItemDto, BaseItemKind, ItemFields, PlaybackProgressInfo, PlaybackStartInfo, PlaybackStopInfo,
  UserItemDataDto,
} from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { getAuthenticationApi } from '@jellyfin/sdk/lib/utils/api/authentication-api.js';
import type { JellyfinConfig } from '@jellymind/contracts';
import axios, { type AxiosInstance } from 'axios';
import { ApprovalRegistry } from './approvals.ts';
import { decide, REVIEWED_VERSION, type PolicyMode } from './policy.ts';

export class ReadOnlyViolation extends Error {
  override name = 'ReadOnlyViolation';
}
export class UnreviewedServerVersion extends Error {
  override name = 'UnreviewedServerVersion';
}

/** One line of the request log. Never holds a query string, header or body. */
export interface RequestLogEntry {
  method: string;
  path: string;
  allowed: boolean;
  detail: string;
}

export interface Library {
  id: string;
  name: string;
  type: string | undefined;
}

export interface ItemQuery {
  libraryId: string;
  types: BaseItemKind[];
  startIndex?: number;
  limit?: number;
  fields?: ItemFields[];
  genres?: string[];
  sortBy?: string;
  sortOrder?: 'Ascending' | 'Descending';
  minDateLastSaved?: string;
}

export interface ItemPage {
  items: BaseItemDto[];
  total: number;
}

export interface ClientIdentity {
  deviceId: string;
  deviceName: string;
  version: string;
}

export interface LibraryEvents {
  onLibraryChanged?(change: { added: string[]; updated: string[]; removed: string[] }): void;
  onUserDataChanged?(): void;
  onStatus?(status: string): void;
}

const path = (template: string, id: string) => template.replace('{id}', encodeURIComponent(id));

/**
 * The only way JellyMind talks to a Jellyfin server. Every request passes `decide` before it
 * leaves the process; the underlying SDK and HTTP client are never exposed.
 */
export class JellyfinClient {
  readonly mode: PolicyMode;
  readonly approvals = new ApprovalRegistry();
  readonly log: RequestLogEntry[] = [];
  readonly #api: Api;
  readonly #http: AxiosInstance;
  readonly #config: JellyfinConfig;
  #userId: string | undefined;

  constructor(config: JellyfinConfig, identity: ClientIdentity) {
    this.#config = config;
    this.#userId = config.userId;
    this.mode = {
      readOnly: config.readOnly,
      allowTranscode: config.allowTranscode,
      allowSignIn: config.allowSignIn,
    };
    // A redirect would leave the checked URL, so none are followed.
    this.#http = axios.create({ maxRedirects: 0, timeout: 30_000 });
    this.#http.interceptors.request.use((request) => {
      const url = new URL(this.#http.getUri(request), `${config.url}/`).href;
      this.assertAllowed(request.method ?? 'GET', url, request.data);
      return request;
    });
    this.#api = new Jellyfin({
      clientInfo: { name: 'JellyMind', version: identity.version },
      deviceInfo: { name: identity.deviceName, id: identity.deviceId },
    }).createApi(config.url, config.apiKey, this.#http);
  }

  get baseUrl(): string {
    return this.#config.url;
  }
  get userId(): string {
    if (!this.#userId) throw new Error('Call connect() first');
    return this.#userId;
  }
  /** For the Electron main process, which attaches it to vetted media requests. */
  get authorizationHeader(): string {
    return this.#api.authorizationHeader;
  }

  /** Throws unless this exact request may be sent. Also used by the Electron request filter. */
  assertAllowed(method: string, absoluteUrl: string, body?: unknown): void {
    const base = this.#config.url;
    let parsedBody = body;
    if (typeof body === 'string') {
      try {
        parsedBody = JSON.parse(body);
      } catch {
        parsedBody = undefined;
      }
    }
    const inside = absoluteUrl.startsWith(`${base}/`);
    const relative = inside ? absoluteUrl.slice(base.length) : '';
    const decision = inside
      ? decide({ method, url: relative, body: parsedBody }, this.mode, this.approvals)
      : ({ allowed: false, reason: 'outside the configured server' } as const);
    const shown = relative.split('?')[0] ?? '';
    this.log.push({
      method: method.toUpperCase(),
      path: shown,
      allowed: decision.allowed,
      detail: decision.allowed ? decision.rule : decision.reason,
    });
    if (this.log.length > 5000) this.log.shift();
    if (!decision.allowed) {
      throw new ReadOnlyViolation(`Blocked ${method.toUpperCase()} ${shown}: ${decision.reason}`);
    }
  }

  async #get<T>(route: string, params: Record<string, unknown> = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      search.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const qs = search.toString();
    const response = await this.#http.get<T>(`${this.#config.url}${route}${qs ? `?${qs}` : ''}`, {
      headers: { Authorization: this.#api.authorizationHeader },
    });
    return response.data;
  }

  async #send(method: 'POST' | 'DELETE', route: string, data?: unknown): Promise<unknown> {
    const response = await this.#http.request({
      method,
      url: `${this.#config.url}${route}`,
      data,
      headers: { Authorization: this.#api.authorizationHeader, 'Content-Type': 'application/json' },
    });
    return response.data;
  }

  serverInfo(): Promise<{ Version?: string; ProductName?: string; ServerName?: string; Id?: string }> {
    return this.#get('/System/Info/Public');
  }

  /**
   * Check the server and work out whose view to read. The policy was reviewed against one server
   * version, so an unreviewed one is refused rather than assumed to behave the same.
   */
  async connect(): Promise<{ version: string; userId: string }> {
    const { Version: version = '' } = await this.serverInfo();
    if (!version.startsWith(`${REVIEWED_VERSION}.`)) {
      throw new UnreviewedServerVersion(
        `Server is ${version || 'unknown'}; the request policy was reviewed for ${REVIEWED_VERSION}.x`,
      );
    }
    if (!this.#userId) {
      const wanted = this.#config.username?.toLowerCase();
      if (!wanted) throw new Error('Set a Jellyfin username or user id');
      const users = await this.#get<{ Id: string; Name: string }[]>('/Users');
      this.#userId = users.find((u) => u.Name.toLowerCase() === wanted)?.Id;
      if (!this.#userId) throw new Error('The configured username is not a user on this server');
    }
    return { version, userId: this.#userId };
  }

  async libraries(): Promise<Library[]> {
    const folders = await this.#get<{ ItemId?: string; Name?: string; CollectionType?: string }[]>(
      '/Library/VirtualFolders',
    );
    return folders.flatMap((f) =>
      f.ItemId ? [{ id: f.ItemId, name: f.Name ?? '', type: f.CollectionType }] : [],
    );
  }

  #learn(page: { Items?: BaseItemDto[] | null; TotalRecordCount?: number }): ItemPage {
    const list = page.Items ?? [];
    this.approvals.learn(list);
    return { items: list, total: page.TotalRecordCount ?? list.length };
  }

  async items(q: ItemQuery): Promise<ItemPage> {
    return this.#learn(
      await this.#get('/Items', {
        userId: this.userId, parentId: q.libraryId, recursive: true, includeItemTypes: q.types,
        startIndex: q.startIndex, limit: q.limit ?? 100, fields: q.fields,
        // Genre names can contain commas, so the server splits this one on pipes.
        genres: q.genres?.join('|'),
        sortBy: q.sortBy, sortOrder: q.sortOrder, minDateLastSaved: q.minDateLastSaved, enableUserData: true,
      }),
    );
  }

  /** Item details by id. Ask for MediaSources before building a stream URL. */
  async itemsById(ids: string[], fields: ItemFields[] = []): Promise<BaseItemDto[]> {
    if (ids.length === 0) return [];
    return this.#learn(
      await this.#get('/Items', { userId: this.userId, ids, fields, enableUserData: true }),
    ).items;
  }

  async resume(libraryId: string, types: BaseItemKind[], limit = 12): Promise<BaseItemDto[]> {
    return this.#learn(
      await this.#get('/UserItems/Resume', {
        userId: this.userId, parentId: libraryId, includeItemTypes: types, limit, enableUserData: true,
      }),
    ).items;
  }

  async nextUp(libraryId: string, limit = 12): Promise<BaseItemDto[]> {
    return this.#learn(
      await this.#get('/Shows/NextUp', { userId: this.userId, parentId: libraryId, limit, enableUserData: true }),
    ).items;
  }

  async genres(libraryId: string): Promise<string[]> {
    const page = await this.#get<{ Items?: BaseItemDto[] }>('/Genres', {
      userId: this.userId, parentId: libraryId, enableImages: false,
    });
    return (page.Items ?? []).flatMap((g) => (g.Name ? [g.Name] : []));
  }

  /** URL of the original file. Throws unless the source was vetted from item data. */
  directPlayUrl(itemId: string, mediaSourceId: string): string {
    const url = `${this.#config.url}${path('/Videos/{id}/stream', itemId)}?${new URLSearchParams({
      static: 'true', mediaSourceId,
    })}`;
    this.assertAllowed('GET', url);
    return url;
  }

  /** URL of an item's image, or undefined when it has none that is safe to fetch. */
  imageUrl(item: BaseItemDto, type: 'Primary' | 'Backdrop' | 'Thumb' | 'Logo', maxWidth: number): string | undefined {
    const tag = type === 'Backdrop' ? item.BackdropImageTags?.[0] : item.ImageTags?.[type];
    if (!item.Id || !tag || !this.approvals.image(item.Id, type, tag)) return undefined;
    return `${this.#config.url}${path('/Items/{id}/Images/', item.Id)}${type}?${new URLSearchParams({
      tag, maxWidth: String(maxWidth), quality: '90',
    })}`;
  }

  /** Listen for library changes. Sends nothing but keep-alives. */
  watch(events: LibraryEvents): () => void {
    const stop = this.#api.subscribe(['LibraryChanged', 'UserDataChanged'] as never, (message: unknown) => {
      const m = message as { MessageType: string; Data?: Record<string, string[]> };
      if (m.MessageType === 'LibraryChanged') {
        events.onLibraryChanged?.({
          added: m.Data?.['ItemsAdded'] ?? [],
          updated: m.Data?.['ItemsUpdated'] ?? [],
          removed: m.Data?.['ItemsRemoved'] ?? [],
        });
      } else events.onUserDataChanged?.();
    });
    // The SDK keeps its socket private, and the connection state is only visible there.
    const socket = (this.#api as unknown as { webSocket?: { onStatusChange(f: (s: unknown) => void): () => void } })
      .webSocket;
    // 1 is WebSocket.OPEN; the SDK passes that number through.
    const stopStatus = socket?.onStatusChange((s) => events.onStatus?.(s === 1 ? 'open' : String(s)));
    return () => {
      stopStatus?.();
      stop();
    };
  }

  // Everything below writes. In read-only mode the guard stops it before it is sent.

  async signIn(username: string, password: string): Promise<void> {
    const { data } = await getAuthenticationApi(this.#api).authenticateUserByName({
      authenticateUserByName: { Username: username, Pw: password },
    });
    this.#useSession(data);
  }
  async quickConnectStart(): Promise<{ code: string; secret: string }> {
    const r = (await this.#send('POST', '/QuickConnect/Initiate')) as { Code: string; Secret: string };
    return { code: r.Code, secret: r.Secret };
  }
  async quickConnectApproved(secret: string): Promise<boolean> {
    return (await this.#get<{ Authenticated?: boolean }>('/QuickConnect/Connect', { secret })).Authenticated === true;
  }
  async quickConnectFinish(secret: string): Promise<void> {
    this.#useSession(await this.#send('POST', '/Users/AuthenticateWithQuickConnect', { Secret: secret }));
  }
  #useSession(result: unknown): void {
    const r = result as { AccessToken?: string | null; User?: { Id?: string } | null };
    if (!r.AccessToken || !r.User?.Id) throw new Error('Sign-in returned no access token');
    this.#api.update({ accessToken: r.AccessToken });
    this.#userId = r.User.Id;
  }

  async reportStart(info: PlaybackStartInfo): Promise<void> {
    await this.#send('POST', '/Sessions/Playing', info);
  }
  async reportProgress(info: PlaybackProgressInfo): Promise<void> {
    await this.#send('POST', '/Sessions/Playing/Progress', info);
  }
  async reportStopped(info: PlaybackStopInfo): Promise<void> {
    await this.#send('POST', '/Sessions/Playing/Stopped', info);
  }
  async setPlayed(itemId: string, played: boolean): Promise<UserItemDataDto> {
    return (await this.#send(played ? 'POST' : 'DELETE', path('/UserPlayedItems/{id}', itemId))) as UserItemDataDto;
  }
  async setFavourite(itemId: string, favourite: boolean): Promise<UserItemDataDto> {
    return (await this.#send(
      favourite ? 'POST' : 'DELETE', path('/UserFavoriteItems/{id}', itemId),
    )) as UserItemDataDto;
  }
}
