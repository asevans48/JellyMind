/**
 * The one place that decides whether a request may be sent to a Jellyfin server.
 *
 * Default deny. A GET is not automatically safe: the Jellyfin 12.4 source was read route by
 * route, and several GETs write. Each exclusion below that matters says why. Re-review this
 * file against the server source before raising REVIEWED_VERSION.
 *
 * Pure, with no imports, so the Electron request filter applies exactly the same rules.
 */

export const REVIEWED_VERSION = '12.4';

export interface PolicyMode {
  readOnly: boolean;
  allowTranscode: boolean;
  allowSignIn: boolean;
}

/** Media and images found safe to fetch, from item data already read. See approvals.ts. */
export interface Approvals {
  directPlay(itemId: string, mediaSourceId: string): boolean;
  /** A local file or disc folder the server has examined, and so are the item's other versions. */
  convertible(itemId: string, mediaSourceId: string): boolean;
  /** Each version of the item is a local file or disc folder the server has examined. */
  everyVersionExamined(itemId: string): boolean;
  image(itemId: string, imageType: string, tag: string): boolean;
  /** The id is a library, series, season or collection, so scoping a query to it holds. */
  scope(id: string): boolean;
  /** The id is the hidden playlists folder, and the client signs in with an API key. */
  playlistsFolder(id: string): boolean;
  /** The server said this id is a playlist, so deleting it deletes no media. */
  playlist(id: string): boolean;
  /** The server said this id is a collection. */
  collection(id: string): boolean;
  /** The server already has a collections library. Without one, making a collection adds a library. */
  hasCollections(): boolean;
}

export interface PolicyRequest {
  method: string;
  /** Path relative to the server's base URL, with the query string. */
  url: string;
  body?: unknown;
}

export type Decision = { allowed: true; rule: string } | { allowed: false; reason: string };

type Group = 'read' | 'sign-in' | 'playback-info' | 'transcode' | 'report' | 'user-data' | 'lists';
type Params = Record<string, string>;
type Check = (ctx: {
  params: Params;
  query: Query;
  body: unknown;
  approvals: Approvals | undefined;
}) => string | undefined;

interface Rule {
  method: string;
  template: string;
  group: Group;
  check?: Check;
  /** The server leaves this route out of its OpenAPI spec. */
  unlisted?: true;
}

const ID = '[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** Parameters match narrow shapes, so `/Items/{itemId}` can never swallow `/Items/Counts`. */
const SHAPES: Record<string, string> = {
  itemId: ID, userId: ID, seriesId: ID, collectionId: ID, routeItemId: ID, mediaSourceId: ID, routeMediaSourceId: ID, playlistId: ID,
  imageType: '[a-z]+', index: '\\d+', imageIndex: '\\d+', routeIndex: '\\d+', width: '\\d+', segment: '\\d+',
  routeFormat: 'vtt|srt|ass|ssa|js',
};

class Query {
  readonly #values = new Map<string, string[]>();
  constructor(search: string) {
    // ASP.NET treats query names case-insensitively, so the check has to as well.
    for (const [k, v] of new URLSearchParams(search)) {
      const key = k.toLowerCase();
      this.#values.set(key, [...(this.#values.get(key) ?? []), v]);
    }
  }
  /** The value, only when the parameter appears exactly once. */
  one(name: string): string | undefined {
    const v = this.#values.get(name.toLowerCase());
    return v?.length === 1 && v[0] ? v[0] : undefined;
  }
  has(name: string): boolean {
    return this.#values.has(name.toLowerCase());
  }
  keys(): string[] {
    return [...this.#values.keys()];
  }
}

const isId = (v: string | undefined) => v !== undefined && new RegExp(`^(?:${ID})$`, 'i').test(v);

/**
 * A user query that loses its parent makes the server build the user's views, which can create
 * and refresh view items (LibraryManager.AddUserToQuery). A parentId only prevents that when it is
 * a library, series, season or collection: the hidden playlists folder drops it. So the parent
 * has to be one already seen in server data, not just any id.
 */
const scoped: Check = ({ query, approvals }) => {
  const parent = query.one('parentId');
  if (!parent || !isId(parent)) return 'needs a single parentId, or the server may create view items';
  return approvals?.scope(parent) ? undefined : 'the parentId is not a library, series or collection seen in server data';
};

/** Reviewed for 12.4. `searchTerm`, `studios`, `artists` and the rest stay out until they are. */
const ITEM_QUERY = new Set([
  'userid', 'parentid', 'ids', 'recursive', 'includeitemtypes', 'startindex', 'limit', 'fields', 'genres', 'sortby',
  'sortorder', 'mindatelastsaved', 'enableuserdata', 'isfavorite', 'isplayed', 'collapseboxsetitems',
]);
/** Asking for only BoxSet or only Playlist makes the server drop the parentId. */
const ITEM_TYPES = new Set(['movie', 'series', 'season', 'episode']);

const items: Check = (ctx) => {
  const { query, approvals } = ctx;
  const unknown = query.keys().find((k) => !ITEM_QUERY.has(k));
  if (unknown) return `the ${unknown} parameter has not been reviewed`;
  if (query.has('includeItemTypes')) {
    const types = query.one('includeItemTypes')?.toLowerCase().split(',') ?? [];
    if (!types.length || !types.every((t) => ITEM_TYPES.has(t))) return 'includeItemTypes has a type that has not been reviewed';
  }
  if (query.has('ids')) {
    const ids = query.one('ids')?.split(',') ?? [];
    return ids.length > 0 && ids.every(isId) && !query.has('parentId')
      ? undefined
      : 'ids must be one comma-separated list of item ids, without a parentId';
  }
  // With nothing but a user, the server lists that user's libraries straight from the database.
  if (isId(query.one('userId')) && query.keys().length === 1) return undefined;
  // Listing playlists is safe only when the server has no user for the query: an API key and no userId.
  const parent = query.one('parentId');
  if (parent && approvals?.playlistsFolder(parent)) {
    return query.has('userId') ? 'listing playlists for a user can create view items' : undefined;
  }
  return scoped(ctx);
};

const nextUp: Check = (ctx) => (isId(ctx.query.one('seriesId')) ? undefined : scoped(ctx));

/**
 * `static=true` still starts ffmpeg for DVD and Blu-ray folders, so the item must be vetted too.
 * Only known parameters pass, so nothing can switch the request into a conversion.
 */
const directPlay: Check = ({ params, query, approvals }) => {
  if (query.one('static')?.toLowerCase() !== 'true') return 'only static=true streams are direct play';
  const extra = query.keys().filter((k) => !['static', 'mediasourceid', 'tag'].includes(k));
  if (extra.length) return `unexpected stream parameters: ${extra.join(', ')}`;
  const source = query.one('mediaSourceId');
  if (!source || !approvals?.directPlay(params['itemId'] ?? '', source)) {
    return 'this media source has not been vetted for direct play';
  }
  return undefined;
};

/** Left out on purpose: `itemId`, `mediaSourceId`, `index` and `format`, which the server puts before those in the path. */
const SUBTITLE_QUERY = new Set(['startpositionticks', 'endpositionticks', 'copytimestamps', 'addvtttimemap']);
/**
 * Reading a subtitle refreshes the item when its first version is a .strm link or has no known video stream. That is the
 * item's own version, whichever one is named (SubtitleEncoder.GetSubtitles, BaseItem.GetMediaSources). So all have to be good.
 */
const subtitle: Check = ({ params, query, approvals }) => {
  const unknown = query.keys().find((k) => !SUBTITLE_QUERY.has(k));
  if (unknown) return `the ${unknown} parameter has not been reviewed`;
  const item = params['routeItemId'] ?? '';
  if (!approvals?.directPlay(item, params['routeMediaSourceId'] ?? '')) return 'this media source has not been vetted for direct play';
  return approvals.everyVersionExamined(item) ? undefined : 'the server has not examined every version of this title';
};

/** Fetching an image that is still a remote URL downloads it and saves it to the item. */
const image: Check = ({ params, query, approvals }) => {
  const tag = query.one('tag');
  return tag && approvals?.image(params['itemId'] ?? '', params['imageType'] ?? '', tag)
    ? undefined
    : 'this image has not been vetted as stored on the server';
};

/** Exactly these parameters, each once, and every id in `lists` a real one. */
const only = (query: Query, names: string[], lists: string[] = []): string | undefined => {
  const keys = query.keys();
  if (keys.length !== names.length || !names.every((n) => query.one(n) !== undefined)) return `needs exactly ${names.join(', ') || 'no parameters'}`;
  return lists.every((n) => (query.one(n) ?? '').split(',').every(isId)) ? undefined : 'has something that is not an id';
};
/** Only these fields. Sharing a list with others is not among them. */
const fields = (body: unknown, allowed: Record<string, (v: unknown) => boolean>): string | undefined => {
  if (typeof body !== 'object' || body === null || !Object.keys(body).length) return 'needs a body';
  const wrong = Object.entries(body).find(([k, v]) => !allowed[k]?.(v));
  return wrong ? `the ${wrong[0]} field is not allowed like that` : undefined;
};

const isNumber = (v: unknown) => Number.isSafeInteger(v);
const isOneId = (v: unknown) => typeof v === 'string' && isId(v);
const UNEXAMINED = 'this media source is not a file that item data showed the server has examined';
/**
 * Only known fields, spelled exactly: the server reads names in any case, and a query parameter beats the body. That
 * leaves out LiveStreamId, which would open a live stream.
 */
const playbackInfo: Check = ({ params, query, body, approvals }) => {
  const wrong = only(query, []) ?? fields(body, {
    UserId: isOneId, MediaSourceId: isOneId, AutoOpenLiveStream: (v) => v === false, DeviceProfile: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
    StartTimeTicks: isNumber, AudioStreamIndex: isNumber, SubtitleStreamIndex: isNumber, MaxStreamingBitrate: isNumber,
  });
  if (wrong) return wrong;
  const b = body as { AutoOpenLiveStream?: unknown; DeviceProfile?: unknown; MediaSourceId?: string };
  if (b.AutoOpenLiveStream !== false) return 'AutoOpenLiveStream must be false';
  // Without one the server falls back to what the device registered.
  if (!b.DeviceProfile) return 'needs a DeviceProfile';
  return approvals?.convertible(params['itemId'] ?? '', b.MediaSourceId ?? '') ? undefined : UNEXAMINED;
};

/**
 * Every parameter 12.4 puts into a TranscodingUrl (StreamInfo.ToUrl), and the two it adds for each segment. Left out on
 * purpose: `liveStreamId`, `static`, and `params`, which can carry all the others.
 */
const HLS_QUERY = new Set([
  'deviceprofileid', 'deviceid', 'mediasourceid', 'videocodec', 'audiocodec', 'audiostreamindex', 'subtitlestreamindex', 'videobitrate', 'audiobitrate',
  'audiosamplerate', 'maxframerate', 'maxwidth', 'maxheight', 'segmentcontainer', 'segmentlength', 'minsegments', 'playsessionid', 'apikey',
  'requirenonanamorphic', 'transcodingmaxaudiochannels', 'enablesubtitlesinmanifest', 'enablempegtsm2tsmode', 'estimatecontentlength', 'transcodeseekinfo',
  'copytimestamps', 'requireavc', 'enableaudiovbrencoding', 'tag', 'subtitlemethod', 'subtitlecodec', 'transcodereasons', 'allowvideostreamcopy',
  'allowaudiostreamcopy', 'alwaysburninsubtitlewhentranscoding', 'runtimeticks', 'actualsegmentlengthticks',
]);
/** Such as `h264-level`: what is known about a stream, or wanted of it. */
const CODEC_OPTION = /^[a-z0-9_]+-[a-z0-9]+$/;
const hls: Check = ({ params, query, approvals }) => {
  const unknown = query.keys().find((k) => !HLS_QUERY.has(k) && !CODEC_OPTION.test(k));
  if (unknown) return `the ${unknown} parameter has not been reviewed`;
  // Without it nothing could stop the conversion.
  if (!isId(query.one('playSessionId'))) return 'needs the play session it belongs to';
  return approvals?.convertible(params['itemId'] ?? '', query.one('mediaSourceId') ?? '') ? undefined : UNEXAMINED;
};

const isName = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const areIds = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string' && isId(x));
const newPlaylist: Check = ({ query, body }) =>
  only(query, []) ?? fields(body, {
    Name: isName, Ids: areIds, UserId: (v) => typeof v === 'string' && isId(v), MediaType: (v) => v === 'Video',
    Users: (v) => Array.isArray(v) && v.length === 0, IsPublic: (v) => v === false,
  });
const aPlaylist = (id: string | undefined, approvals: Approvals | undefined) =>
  approvals?.playlist(id ?? '') ? undefined : 'that id is not a playlist seen in server data';
const aCollection = (id: string | undefined, approvals: Approvals | undefined) =>
  approvals?.collection(id ?? '') ? undefined : 'that id is not a collection seen in server data';

const read = (template: string, check?: Check): Rule => ({ method: 'GET', template, group: 'read', check });

export const RULES: readonly Rule[] = [
  read('/System/Info/Public'),
  read('/Users'),
  read('/Users/Me'),
  read('/Users/{userId}'),
  read('/QuickConnect/Enabled'),
  // Library list. Used instead of /UserViews, which can create view items.
  read('/Library/VirtualFolders'),
  // Item details come from /Items?ids=. /Items/{itemId} refreshes people on demand.
  read('/Items', items),
  // Administrators only. The one way to find the hidden playlists folder.
  read('/Library/MediaFolders', ({ query }) => (query.keys().length ? 'takes no parameters' : undefined)),
  // Checks that the user may see the playlist, and reads it without building views.
  read('/Playlists/{playlistId}/Items', ({ query }) =>
    isId(query.one('userId')) ? undefined : 'needs the userId the playlist is read for'),
  read('/UserItems/Resume', scoped),
  read('/Shows/NextUp', nextUp),
  // The list only. /Genres/{genreName} creates the genre when the name is unknown.
  read('/Genres', scoped),
  read('/MediaSegments/{itemId}'),
  // Not /Items/{itemId}/Images, which rewrites the item's image records.
  read('/Items/{itemId}/Images/{imageType}', image),
  read('/Items/{itemId}/Images/{imageType}/{imageIndex}', image),
  read('/Videos/{itemId}/Trickplay/{width}/{index}.jpg'),
  read('/Videos/{routeItemId}/{routeMediaSourceId}/Subtitles/{routeIndex}/Stream.{routeFormat}', subtitle),
  read('/Videos/{itemId}/stream', directPlay),

  { method: 'POST', template: '/Users/AuthenticateByName', group: 'sign-in' },
  { method: 'POST', template: '/QuickConnect/Initiate', group: 'sign-in' },
  { method: 'GET', template: '/QuickConnect/Connect', group: 'sign-in' },
  { method: 'POST', template: '/Users/AuthenticateWithQuickConnect', group: 'sign-in' },

  /*
   * Converting video. Read in the 12.4 source (tag v12.4) on 2026-12-29. On only with `allowTranscode`, in read-only mode too.
   *
   * Asks how to play a file. It starts nothing and saves nothing, except that it refreshes all metadata of an item whose
   * path is a .strm link or whose first media source has no known video stream (MediaSourceManager.GetPlaybackMediaSources).
   * `convertible` rules both out.
   */
  { method: 'POST', template: '/Items/{itemId}/PlaybackInfo', group: 'playback-info', check: playbackInfo },
  // Written on the spot from what the server knows. Starts nothing, saves nothing.
  { method: 'GET', template: '/Videos/{itemId}/master.m3u8', group: 'transcode', check: hls, unlisted: true },
  /*
   * The list of pieces. Starts no conversion. When the picture of an .mkv file is only repackaged, the server reads where
   * its key frames are and keeps that in its database (table KeyframeData, by item id). Nothing a viewer sees changes.
   */
  { method: 'GET', template: '/Videos/{itemId}/main.m3u8', group: 'transcode', check: hls, unlisted: true },
  /*
   * One piece. Starts ffmpeg, also after a stop, which writes pieces to the server's transcode folder and a log with the
   * file's path to its log folder. To draw subtitles in, the server first takes subtitles and fonts out of the file into its
   * own data folder, and keeps them. The media file and its metadata are only read.
   */
  { method: 'GET', template: '/Videos/{itemId}/hls1/main/{segment}.ts', group: 'transcode', check: hls, unlisted: true },
  /*
   * Ends ffmpeg and deletes its pieces. The server looks only at the play session when there is one, whoever it belongs to,
   * and at the device when there is none: that would end everything the device has running. So both are needed.
   */
  { method: 'DELETE', template: '/Videos/ActiveEncodings', group: 'transcode', unlisted: true, check: ({ query }) =>
    only(query, ['deviceId', 'playSessionId']) ?? (isId(query.one('playSessionId')) ? undefined : 'needs one play session') },

  { method: 'POST', template: '/Sessions/Playing', group: 'report' },
  { method: 'POST', template: '/Sessions/Playing/Progress', group: 'report' },
  { method: 'POST', template: '/Sessions/Playing/Stopped', group: 'report' },

  { method: 'POST', template: '/UserPlayedItems/{itemId}', group: 'user-data' },
  { method: 'DELETE', template: '/UserPlayedItems/{itemId}', group: 'user-data' },
  { method: 'POST', template: '/UserFavoriteItems/{itemId}', group: 'user-data' },
  { method: 'DELETE', template: '/UserFavoriteItems/{itemId}', group: 'user-data' },
  { method: 'POST', template: '/UserItems/{itemId}/Rating', group: 'user-data' },
  { method: 'DELETE', template: '/UserItems/{itemId}/Rating', group: 'user-data' },

  // Playlists and collections, only after the viewer approved the change. Never media or its details.
  { method: 'POST', template: '/Playlists', group: 'lists', check: newPlaylist },
  { method: 'POST', template: '/Playlists/{playlistId}', group: 'lists', check: ({ params, query, body, approvals }) =>
    aPlaylist(params['playlistId'], approvals) ?? only(query, []) ?? fields(body, { Name: isName, Ids: areIds }) },
  { method: 'POST', template: '/Playlists/{playlistId}/Items', group: 'lists', check: ({ params, query, approvals }) =>
    aPlaylist(params['playlistId'], approvals) ?? only(query, ['ids', 'userId'], ['ids', 'userId']) },
  { method: 'DELETE', template: '/Playlists/{playlistId}/Items', group: 'lists', check: ({ params, query, approvals }) =>
    aPlaylist(params['playlistId'], approvals) ?? only(query, ['entryIds'], ['entryIds']) },
  { method: 'POST', template: '/Collections', group: 'lists', check: ({ query, approvals }) =>
    approvals?.hasCollections() ? only(query, ['name', 'ids', 'isLocked'], ['ids']) : 'there is no collections library, so this would add one' },
  { method: 'POST', template: '/Collections/{collectionId}/Items', group: 'lists', check: ({ params, query, approvals }) =>
    aCollection(params['collectionId'], approvals) ?? only(query, ['ids'], ['ids']) },
  { method: 'DELETE', template: '/Collections/{collectionId}/Items', group: 'lists', check: ({ params, query, approvals }) =>
    aCollection(params['collectionId'], approvals) ?? only(query, ['ids'], ['ids']) },
  // This deletes the item's folder too. A playlist's holds nothing else; a collection's, or a title's, can hold media.
  { method: 'DELETE', template: '/Items/{itemId}', group: 'lists', check: ({ params, query, approvals }) =>
    aPlaylist(params['itemId'], approvals) ?? only(query, []) },
];

const compiled = RULES.map((rule) => {
  const names: string[] = [];
  const source = rule.template
    .split(/(\{\w+\})/)
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.]/g, '\\.');
      const shape = SHAPES[name];
      if (!shape) throw new Error(`No shape for path parameter ${name}`);
      names.push(name);
      return `(${shape})`;
    })
    .join('');
  return { rule, names, pattern: new RegExp(`^${source}$`, 'i') };
});

function groupAllowed(group: Group, mode: PolicyMode): boolean {
  switch (group) {
    case 'read':
      return true;
    case 'sign-in':
      return !mode.readOnly || mode.allowSignIn;
    case 'playback-info':
    case 'transcode':
      return mode.allowTranscode;
    case 'report':
    case 'user-data':
    case 'lists':
      return !mode.readOnly;
  }
}

export function decide(request: PolicyRequest, mode: PolicyMode, approvals?: Approvals): Decision {
  const deny = (reason: string): Decision => ({ allowed: false, reason });
  const method = request.method.toUpperCase();
  const cut = request.url.indexOf('?');
  const path = cut < 0 ? request.url : request.url.slice(0, cut);
  const search = cut < 0 ? '' : request.url.slice(cut + 1);

  // Refuse anything the server could read differently than this check does.
  if (!path.startsWith('/') || /[%\\#;]|\/\/|\/\.{1,2}(?:\/|$)/.test(path)) return deny('ambiguous path');

  const query = new Query(search);
  let blocked: string | undefined;
  for (const { rule, names, pattern } of compiled) {
    if (rule.method !== method) continue;
    const match = pattern.exec(path);
    if (!match) continue;
    if (!groupAllowed(rule.group, mode)) {
      blocked = `${rule.group} requests are off in this mode`;
      continue;
    }
    const params = Object.fromEntries(names.map((n, i) => [n, match[i + 1] ?? '']));
    const problem = rule.check?.({ params, query, body: request.body, approvals });
    if (problem === undefined) return { allowed: true, rule: `${method} ${rule.template}` };
    blocked = problem;
  }
  return deny(blocked ?? 'not on the allowlist');
}
