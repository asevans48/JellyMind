import { Jellyfin, type Api } from '@jellyfin/sdk';
import type {
  BaseItemDto, BaseItemKind, ItemFields, PlaybackInfoDto, PlaybackInfoResponse, PlaybackProgressInfo, PlaybackStartInfo, PlaybackStopInfo,
  UserItemDataDto,
} from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { getAuthenticationApi } from '@jellyfin/sdk/lib/utils/api/authentication-api.js';
import type { JellyfinConfig } from '@jellymind/contracts';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import { ApprovalRegistry } from './approvals.ts';
import { deviceProfile, type Device } from './device.ts';
import { PlaybackRefused, workIn, type FilePlan, type PlaybackOptions, type PlaybackPlan } from './playback.ts';
import { decide, REVIEWED_VERSION, type PolicyMode } from './policy.ts';

export class ReadOnlyViolation extends Error {
  override name = 'ReadOnlyViolation';
}
export class UnreviewedServerVersion extends Error {
  override name = 'UnreviewedServerVersion';
}
/**
 * A request that Jellyfin refused or did not answer. Made without the original error, which holds the request: the
 * viewer's token, the address with its query, a password being sent, and what the server answered.
 */
export class JellyfinError extends Error {
  override name = 'JellyfinError';
  /** What Jellyfin answered. Undefined when it did not. */
  readonly status: number | undefined;
  /** Why there was no answer, such as ECONNREFUSED. */
  readonly code: string | undefined;
  constructor({ status, code }: { status?: number; code?: string }) {
    super(status === undefined ? `Jellyfin did not answer (${code ?? 'no reason given'})` : `Jellyfin answered ${status}`);
    this.status = status;
    this.code = code;
  }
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
  /** A library, or a series whose seasons and episodes are wanted. */
  libraryId: string;
  types: BaseItemKind[];
  startIndex?: number;
  limit?: number;
  fields?: ItemFields[];
  genres?: string[];
  sortBy?: string;
  sortOrder?: 'Ascending' | 'Descending';
  minDateLastSaved?: string;
  favourite?: boolean;
  /** False leaves out what the user watched, which spares the server work for long lists. */
  userData?: boolean;
}

export interface Segment {
  type: string;
  start: number;
  end: number;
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
  /** "open" once it listens. The first try that fails is told as well, as "disconnected". */
  onStatus?(status: string): void;
}

/** So that no address gets too long. */
const chunks = (ids: readonly string[], size = 80): string[][] => Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ids.slice(i * size, (i + 1) * size));
/** Everything but our own refusal is replaced: errors from Node can hold an address too. */
const withoutRequest = (e: unknown): never => {
  if (e instanceof ReadOnlyViolation) throw e;
  if (axios.isAxiosError(e) && e.response) throw new JellyfinError({ status: e.response.status });
  const { code } = (e ?? {}) as { code?: unknown };
  throw new JellyfinError(typeof code === 'string' ? { code } : {});
};
/**
 * Where the platform follows redirects whatever it is told, as on Vega, an answer from anywhere else than the address that
 * was checked is no answer. Node follows none, and says nothing here.
 */
const fromWhereItWasAsked = (response: AxiosResponse): AxiosResponse => {
  const { responseURL } = (response.request ?? {}) as { responseURL?: string };
  if (responseURL && new URL(responseURL).href !== new URL(axios.getUri(response.config)).href) throw new JellyfinError({ code: 'ERR_REDIRECTED' });
  return response;
};
const statusOf = (e: unknown) => (e instanceof JellyfinError ? e.status : undefined);
const path = (template: string, id: string) => template.replace('{id}', encodeURIComponent(id));

/**
 * The only way JellyMind talks to a Jellyfin server. Every request passes `decide` before it
 * leaves the process; the underlying SDK and HTTP client are never exposed.
 */
export class JellyfinClient {
  readonly mode: PolicyMode;
  readonly approvals = new ApprovalRegistry();
  readonly log: RequestLogEntry[] = [];
  readonly #jellyfin: Jellyfin;
  readonly #api: Api;
  readonly #http: AxiosInstance;
  readonly #config: JellyfinConfig;
  readonly #deviceId: string;
  #userId: string | undefined;
  #name: string | undefined;
  /** An API key has no user behind it, which changes what is safe to ask for. */
  #usesApiKey = false;
  /** Lists playlists for a user who signed in, since their own token has no safe way to. Used for nothing else. */
  #listing: string | undefined;

  constructor(config: JellyfinConfig, identity: ClientIdentity) {
    this.#config = config;
    this.#deviceId = identity.deviceId;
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
    // The SDK sends with this instance too, so no request has another way out.
    this.#http.interceptors.response.use(fromWhereItWasAsked, withoutRequest);
    this.#jellyfin = new Jellyfin({
      clientInfo: { name: 'JellyMind', version: identity.version },
      deviceInfo: { name: identity.deviceName, id: identity.deviceId },
    });
    this.#api = this.#jellyfin.createApi(config.url, config.apiKey, this.#http);
  }

  get baseUrl(): string {
    return this.#config.url;
  }
  get usesApiKey(): boolean {
    return this.#usesApiKey;
  }
  /** As the server spells it, after signing in. */
  get username(): string | undefined {
    return this.#name;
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

  async #get<T>(route: string, params: Record<string, unknown> = {}, authorization = this.#api.authorizationHeader): Promise<T> {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      search.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const qs = search.toString();
    const response = await this.#http.get<T>(`${this.#config.url}${route}${qs ? `?${qs}` : ''}`, {
      headers: { Authorization: authorization },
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

  /** Do this before signing in, so no write reaches a version nobody has reviewed. */
  async checkVersion(): Promise<string> {
    const { Version: version = '' } = await this.serverInfo();
    if (!version.startsWith(`${REVIEWED_VERSION}.`)) {
      throw new UnreviewedServerVersion(
        `Server is ${version || 'unknown'}; the request policy was reviewed for ${REVIEWED_VERSION}.x`,
      );
    }
    return version;
  }

  /**
   * Check the server and work out whose view to read. The policy was reviewed against one server
   * version, so an unreviewed one is refused rather than assumed to behave the same.
   */
  async connect(): Promise<{ version: string; userId: string }> {
    const version = await this.checkVersion();
    if (!this.#userId) {
      const wanted = this.#config.username?.toLowerCase();
      if (!wanted) throw new Error('Set a Jellyfin username or user id');
      const users = await this.#get<{ Id: string; Name: string }[]>('/Users');
      this.#userId = users.find((u) => u.Name.toLowerCase() === wanted)?.Id;
      if (!this.#userId) throw new Error('The configured username is not a user on this server');
    }
    // The server answers 400 here for an API key and 200 for a user's own token.
    this.#usesApiKey = await this.#get('/Users/Me').then(
      () => false,
      (e: unknown) => statusOf(e) === 400,
    );
    return { version, userId: this.#userId };
  }

  /**
   * The user behind the token, as the server says. An API key has none, so then it is `named`, if there is such a
   * user. Undefined without either. Fails when the token is not valid.
   */
  async tokenUser(named?: string): Promise<{ id: string; administrator: boolean } | undefined> {
    type User = { Id?: string; Policy?: { IsAdministrator?: boolean } };
    const of = (u: User | undefined) => (u?.Id ? { id: u.Id, administrator: u.Policy?.IsAdministrator === true } : undefined);
    try {
      return of(await this.#get<User>('/Users/Me'));
    } catch (e) {
      if (statusOf(e) !== 400) throw e;
    }
    const wanted = named?.replaceAll('-', '').toLowerCase();
    return wanted ? of((await this.#get<User[]>('/Users')).find((u) => u.Id?.replaceAll('-', '').toLowerCase() === wanted)) : undefined;
  }

  async libraries(): Promise<Library[]> {
    const found = this.#usesApiKey ? await this.#allLibraries() : await this.#myLibraries();
    // A playlists folder must never count as a scope; see ApprovalRegistry.
    const libraries = found.filter((l) => l.type !== 'playlists');
    for (const l of libraries) this.approvals.learnLibrary(l.id, l.type);
    return libraries;
  }

  /** What this user may see. The other route needs an administrator. */
  async #myLibraries(): Promise<Library[]> {
    const page = await this.#get<{ Items?: BaseItemDto[] }>('/Items', { userId: this.userId });
    return (page.Items ?? []).flatMap((f) => (f.Id ? [{ id: f.Id, name: f.Name ?? '', type: f.CollectionType }] : []));
  }

  async #allLibraries(): Promise<Library[]> {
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
        sortBy: q.sortBy, sortOrder: q.sortOrder, minDateLastSaved: q.minDateLastSaved, enableUserData: q.userData ?? true,
        isFavorite: q.favourite, collapseBoxSetItems: false,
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

  /** The contents of a library or collection, one level down. Asks for no type: see policy `items`. */
  async children(parentId: string, fields: ItemFields[] = []): Promise<BaseItemDto[]> {
    return this.#learn(
      await this.#get('/Items', { userId: this.userId, parentId, fields, enableUserData: true }),
    ).items;
  }

  /**
   * An API key to list playlists with, beside the user's own sign-in. Answers whether it was taken:
   * a user's token is refused like a wrong key, because with one the same request could write.
   */
  async useApiKey(key: string | undefined): Promise<boolean> {
    if (!key) {
      this.#listing = undefined;
      return true;
    }
    const header = this.#jellyfin.createApi(this.#config.url, key, this.#http).authorizationHeader;
    // The server answers 400 to a key, which belongs to no user.
    const isKey = await this.#get('/Users/Me', {}, header).then(() => false, (e: unknown) => {
      const code = statusOf(e);
      if (code === 400 || code === 401) return code === 400;
      throw e;
    });
    if (isKey) this.#listing = header;
    return isKey;
  }

  /**
   * Playlists this user may open. Needs an API key: with a user's own token there is no way to
   * list them that is known not to write, so without one the answer is undefined.
   */
  async playlists(): Promise<BaseItemDto[] | undefined> {
    const asKey = this.#usesApiKey ? this.#api.authorizationHeader : this.#listing;
    if (!asKey) return undefined;
    const folders = await this.#get<{ Items?: BaseItemDto[] }>('/Library/MediaFolders', {}, asKey);
    const folder = folders.Items?.find((f) => f.CollectionType === 'playlists')?.Id;
    if (!folder) return [];
    this.approvals.learnPlaylistsFolder(folder);
    const all = this.#learn(await this.#get('/Items', { parentId: folder }, asKey)).items;
    // That list has everyone's playlists. Keep only what the server lets this user open.
    const mine: BaseItemDto[] = [];
    for (const p of all) if (p.Id && (await this.playlistItems(p.Id))) mine.push(p);
    return mine;
  }

  /** In playlist order, or undefined when this user may not see the playlist. */
  async playlistItems(playlistId: string, fields: ItemFields[] = []): Promise<BaseItemDto[] | undefined> {
    try {
      const route = path('/Playlists/{id}/Items', playlistId);
      return this.#learn(await this.#get(route, { userId: this.userId, fields, enableUserData: true })).items;
    } catch (e) {
      if (statusOf(e) === 403 || statusOf(e) === 404) return undefined;
      throw e;
    }
  }

  /** Intro, credits and so on, in seconds. */
  async segments(itemId: string): Promise<Segment[]> {
    const page = await this.#get<{ Items?: { Type?: string; StartTicks?: number; EndTicks?: number }[] }>(
      path('/MediaSegments/{id}', itemId),
    );
    return (page.Items ?? []).map((s) => ({
      type: s.Type ?? '', start: (s.StartTicks ?? 0) / 1e7, end: (s.EndTicks ?? 0) / 1e7,
    }));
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

  /**
   * Asks Jellyfin how this device can play a title. Needs `allowTranscode`. Starts no conversion: that happens when the
   * player asks for the first piece of the stream. Throws PlaybackRefused when it cannot be played.
   */
  async playback(itemId: string, device: Device, options: PlaybackOptions = {}): Promise<PlaybackPlan> {
    const [item] = await this.itemsById([itemId], ['MediaSources']);
    const plain = (id: string | null | undefined) => id?.replaceAll('-', '').toLowerCase();
    const wanted = plain(options.mediaSourceId);
    const source = item?.MediaSources?.find((s) => !wanted || plain(s.Id) === wanted);
    if (!source?.Id || !this.approvals.convertible(itemId, source.Id)) throw new PlaybackRefused('not-examined');

    const question: PlaybackInfoDto = {
      UserId: this.userId, MediaSourceId: source.Id, DeviceProfile: deviceProfile(device), AutoOpenLiveStream: false,
      // Without a number Jellyfin picks a subtitle by the viewer's settings, and would convert the video to draw it in.
      SubtitleStreamIndex: options.subtitleIndex ?? -1,
      ...(options.audioIndex === undefined ? {} : { AudioStreamIndex: options.audioIndex }),
      ...(options.start ? { StartTimeTicks: Math.round(options.start * 1e7) } : {}),
      ...(options.maxBitrate === undefined ? {} : { MaxStreamingBitrate: options.maxBitrate }),
    };
    const answer = (await this.#send('POST', path('/Items/{id}/PlaybackInfo', itemId), question)) as PlaybackInfoResponse;
    if (answer.ErrorCode) throw new PlaybackRefused(answer.ErrorCode === 'NotAllowed' ? 'not-allowed' : 'no-way');
    const offered = answer.MediaSources?.find((s) => plain(s.Id) === plain(source.Id));
    if (!offered || !answer.PlaySessionId) throw new PlaybackRefused('no-way');

    const plan = {
      itemId, mediaSourceId: source.Id, playSessionId: answer.PlaySessionId, start: options.start ?? 0,
      audioIndex: offered.DefaultAudioStreamIndex ?? options.audioIndex, subtitleIndex: options.subtitleIndex, maxBitrate: options.maxBitrate,
    };
    if (offered.SupportsDirectPlay) {
      return { ...plan, kind: 'file', work: 'as-is', url: this.directPlayUrl(itemId, source.Id), authorization: this.authorizationHeader };
    }
    // Relative to the server's own address, which may have a path. Without rights to convert it can be missing, or be no HLS address.
    const at = offered.TranscodingUrl;
    if (!at?.startsWith('/') || offered.TranscodingSubProtocol !== 'hls') {
      const may = await this.#mayConvert();
      throw new PlaybackRefused(may.video && may.sound && may.repackage ? 'no-way' : 'not-allowed');
    }
    const { work, sound, reasons } = workIn(at, offered, device);
    // For an account that may not convert, Jellyfin still returns an address, and then sends the picture or the sound
    // unconverted. A Fire TV shows nothing at all for that, not even an error.
    if (work !== 'repackaged') {
      const may = await this.#mayConvert();
      if ((work === 'converted' && !may.video) || (sound && !may.sound)) throw new PlaybackRefused('not-allowed');
    }
    const url = `${this.#config.url}${at}`;
    this.assertAllowed('GET', url);
    return { ...plan, kind: 'stream', work, reasons, url };
  }

  /**
   * Asks for the first bytes of a planned file, before a player does. A player that sends the sign-in to wherever it is
   * redirected must not be given an address that redirects, and a file that is gone is a plain error here.
   */
  async checkFile(plan: FilePlan): Promise<void> {
    const enough = new AbortController();
    await this.#http.get(plan.url, {
      headers: { Authorization: plan.authorization, Range: 'bytes=0-1' }, responseType: 'arraybuffer', signal: enough.signal,
      // Should the range be passed over, that is no reason to read a whole film.
      onDownloadProgress: ({ loaded }) => loaded > 1_000_000 && enough.abort(),
    });
  }

  async #mayConvert(): Promise<{ video: boolean; sound: boolean; repackage: boolean }> {
    type Policy = { EnableVideoPlaybackTranscoding?: boolean; EnableAudioPlaybackTranscoding?: boolean; EnablePlaybackRemuxing?: boolean };
    const { Policy: p } = await this.#get<{ Policy?: Policy }>(path('/Users/{id}', this.userId));
    return { video: p?.EnableVideoPlaybackTranscoding !== false, sound: p?.EnableAudioPlaybackTranscoding !== false, repackage: p?.EnablePlaybackRemuxing !== false };
  }

  /**
   * Ends a conversion, so nothing keeps running on the server. Stop the player first: a piece it asks for afterwards
   * starts the conversion again. Harmless when none is running.
   */
  async stopConversion(playSessionId: string): Promise<void> {
    await this.#send('DELETE', `/Videos/ActiveEncodings?${new URLSearchParams({ deviceId: this.#deviceId, playSessionId })}`);
  }

  /**
   * Another sound track, subtitle, limit or place: ends the running conversion, then asks again. What `change` leaves out
   * stays as it was, so give `start` too when the viewer has moved on. Stop the player first, as for `stopConversion`.
   */
  async changePlayback(plan: PlaybackPlan, device: Device, change: PlaybackOptions): Promise<PlaybackPlan> {
    if (plan.kind === 'stream') await this.stopConversion(plan.playSessionId);
    const { mediaSourceId, start, audioIndex, subtitleIndex, maxBitrate } = plan;
    return this.playback(plan.itemId, device, { mediaSourceId, start, audioIndex, subtitleIndex, maxBitrate, ...change });
  }

  /** Fetches a playlist or a piece of a planned stream, for checks. A player does this by itself. The first piece starts the conversion. */
  async readStream(url: string): Promise<{ type: string; data: Uint8Array }> {
    // The first piece can take a small machine a while.
    const r = await this.#http.get<ArrayBuffer>(url, { responseType: 'arraybuffer', timeout: 120_000 });
    return { type: String(r.headers['content-type'] ?? ''), data: new Uint8Array(r.data) };
  }

  /** URL of an item's image, or undefined when it has none that is safe to fetch. */
  imageUrl(item: BaseItemDto, type: 'Primary' | 'Backdrop' | 'Thumb' | 'Logo', maxWidth: number): string | undefined {
    const tag = type === 'Backdrop' ? item.BackdropImageTags?.[0] : item.ImageTags?.[type];
    return item.Id && tag ? this.imageUrlFor(item.Id, type, tag, maxWidth) : undefined;
  }
  imageUrlFor(id: string, type: string, tag: string, maxWidth: number): string | undefined {
    if (!this.approvals.image(id, type, tag)) return undefined;
    return `${this.#config.url}${path('/Items/{id}/Images/', id)}${type}?${new URLSearchParams({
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
    const socket = (this.#api as unknown as { webSocket?: { onStatusChange(f: (s: unknown) => void): () => void; socket?: WebSocket } })
      .webSocket;
    // 1 is WebSocket.OPEN; the SDK passes that number through.
    const stopStatus = socket?.onStatusChange((s) => events.onStatus?.(s === 1 ? 'open' : String(s)));
    // It starts out as disconnected for the SDK, which therefore tells nobody that the first try came to nothing.
    const failed = () => events.onStatus?.('disconnected');
    const first = socket?.socket;
    first?.addEventListener('close', failed, { once: true });
    return () => {
      first?.removeEventListener('close', failed);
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
    const r = result as { AccessToken?: string | null; User?: { Id?: string; Name?: string | null } | null };
    if (!r.AccessToken || !r.User?.Id) throw new Error('Sign-in returned no access token');
    this.#api.update({ accessToken: r.AccessToken });
    this.#userId = r.User.Id;
    this.#name = r.User.Name ?? undefined;
    this.#usesApiKey = false;
  }
  /** What to keep so the next start can skip signing in. A secret: store it encrypted. */
  get accessToken(): string {
    return this.#api.accessToken;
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
  /** A private playlist of this user. Answers its id. */
  async createPlaylist(name: string, ids: readonly string[]): Promise<string> {
    const made = (await this.#send('POST', '/Playlists', { Name: name, Ids: ids, UserId: this.userId, MediaType: 'Video', Users: [], IsPublic: false })) as { Id?: string };
    if (!made.Id) throw new Error('The server did not say which playlist it made');
    // Read back, so the server confirms what it is before anything else is done to it.
    await this.itemsById([made.Id]);
    return made.Id;
  }
  async addToPlaylist(id: string, ids: readonly string[]): Promise<void> {
    for (const part of chunks(ids)) await this.#send('POST', `${path('/Playlists/{id}/Items', id)}?${new URLSearchParams({ ids: part.join(','), userId: this.userId })}`);
  }
  async removeFromPlaylist(id: string, ids: readonly string[]): Promise<void> {
    const gone = new Set(ids);
    const entries = ((await this.playlistItems(id)) ?? []).filter((i) => i.Id && gone.has(i.Id)) as (BaseItemDto & { PlaylistItemId?: string | null })[];
    for (const part of chunks(entries.flatMap((e) => e.PlaylistItemId ?? e.Id ?? []))) {
      await this.#send('DELETE', `${path('/Playlists/{id}/Items', id)}?${new URLSearchParams({ entryIds: part.join(',') })}`);
    }
  }
  /** `ids` replaces the contents, which is how a new order is given. */
  async updatePlaylist(id: string, change: { name?: string; ids?: readonly string[] }): Promise<void> {
    await this.#send('POST', path('/Playlists/{id}', id), { ...(change.name ? { Name: change.name } : {}), ...(change.ids ? { Ids: change.ids } : {}) });
  }
  /** Refused unless the server said that this id is a playlist. */
  async deletePlaylist(id: string): Promise<void> {
    await this.#send('DELETE', path('/Items/{id}', id));
  }
  async createCollection(name: string, ids: readonly string[]): Promise<string> {
    const [first = [], ...rest] = chunks(ids);
    // Locked, so the server does not look up details for it on the internet.
    const made = (await this.#send('POST', `/Collections?${new URLSearchParams({ name, ids: first.join(','), isLocked: 'true' })}`)) as { Id?: string };
    if (!made.Id) throw new Error('The server did not say which collection it made');
    await this.itemsById([made.Id]);
    for (const part of rest) await this.addToCollection(made.Id, part);
    return made.Id;
  }
  async addToCollection(id: string, ids: readonly string[]): Promise<void> {
    for (const part of chunks(ids)) await this.#send('POST', `${path('/Collections/{id}/Items', id)}?${new URLSearchParams({ ids: part.join(',') })}`);
  }
  async removeFromCollection(id: string, ids: readonly string[]): Promise<void> {
    for (const part of chunks(ids)) await this.#send('DELETE', `${path('/Collections/{id}/Items', id)}?${new URLSearchParams({ ids: part.join(',') })}`);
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
