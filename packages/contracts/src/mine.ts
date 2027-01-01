import { z } from 'zod';

/** The most a JellyMind server keeps. Each limit has a sentence for whoever goes past it. */
export const MOST = {
  /** Rows sent at once. */
  rows: 5000, listTitles: 10_000, listName: 200, channelTitles: 2000, channelName: 100, genres: 100, genreName: 200,
  /** For one viewer. */
  channels: 200, lists: 500, later: 2000, places: 1000, titles: 100_000,
} as const;
const n = (x: number) => x.toLocaleString('en');

const Id = z.string().regex(/^[0-9a-f-]{32,36}$/i);
export const ChannelIdSchema = z.union([Id, z.literal('now'), z.string().regex(/^like:[0-9a-f-]{32,36}$/i)]);
const Genres = z.array(z.string().min(1).max(MOST.genreName)).max(MOST.genres);
const At = z.iso.datetime().optional();

const Place = z.object({
  round: z.int().min(0), done: z.array(Id).max(20_000), last: Id.optional(), now: Id.optional(), episodes: z.record(Id, Id), at: At,
});
/** One thing a viewer told JellyMind. Rows are written and deleted one by one, and the last write of a row wins. */
export const MineRowSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rating'), id: Id, value: z.object({ stars: z.int().min(1).max(5) }) }),
  /** Not interested. */
  z.object({ kind: z.literal('hidden'), id: Id, value: z.object({}) }),
  /** Genres the viewer put on a title and took off it. */
  z.object({ kind: z.literal('genres'), id: Id, value: z.object({ added: Genres, removed: Genres }) }),
  /** The Watch later queue goes by `rank`, the lowest first. */
  z.object({ kind: z.literal('later'), id: Id, value: z.object({ rank: z.number(), again: z.array(Id).max(MOST.listTitles).optional() }) }),
  /** In read-only mode, what Jellyfin would otherwise be told. */
  z.object({ kind: z.literal('watched'), id: Id, value: z.object({ played: z.boolean().optional(), position: z.number().min(0).optional(), seriesId: Id.optional(), at: At }) }),
  z.object({ kind: z.literal('saved'), id: Id, value: z.object({ on: z.boolean(), seriesId: Id.optional(), at: At }) }),
  z.object({
    kind: z.literal('list'), id: Id, value: z.object({
      kind: z.enum(['playlist', 'collection']), title: z.string().max(MOST.listName, `The name of a list can have at most ${MOST.listName} characters`),
      items: z.array(Id).max(MOST.listTitles, `A list can hold at most ${n(MOST.listTitles)} titles`),
    }),
  }),
  /** A playlist that JellyMind made on the media server. */
  z.object({ kind: z.literal('made'), id: Id, value: z.object({}) }),
  /** How far a channel has been watched. */
  z.object({ kind: z.literal('place'), id: ChannelIdSchema, value: Place }),
]);
export type MineRow = z.infer<typeof MineRowSchema>;
export type MineKind = MineRow['kind'];
export type MineValue<K extends MineKind> = Extract<MineRow, { kind: K }>['value'];
const Kind = z.enum(['rating', 'hidden', 'genres', 'later', 'watched', 'saved', 'list', 'made', 'place']);

const Among = <T extends z.ZodType>(value: T) => z.array(value.nullable()).max(100).optional();
/** What a channel is. `Runtime` differs, since JSON has no Infinity. */
export const channelSchema = <T extends z.ZodType<number>>(Runtime: T) => z.object({
  id: Id.optional(), title: z.string().trim().min(1).max(MOST.channelName, `The name of a channel can have at most ${MOST.channelName} characters`),
  seed: z.int().min(0), unwatched: z.boolean().optional(), reach: z.enum(['close', 'normal', 'wide']).optional(),
  without: z.array(Id).max(MOST.channelTitles, `At most ${n(MOST.channelTitles)} titles can be kept off a channel`).optional(),
  /** Missing from an app that does not know it, and then the server keeps what it has. An app that does sends an empty list for none. */
  notGenres: z.array(z.string().max(200)).max(200).optional(),
}).and(z.union([
  z.object({ items: z.array(Id).min(1).max(MOST.channelTitles, `A channel can start from at most ${n(MOST.channelTitles)} titles`), alike: z.boolean().optional(), rules: z.undefined().optional() }),
  z.object({
    items: z.undefined().optional(), alike: z.undefined().optional(),
    rules: z.object({
      type: z.enum(['Movie', 'Series']).optional(), genres: z.array(z.string().max(200)).max(200).optional(), anyGenre: z.boolean().optional(),
      decades: Among(z.int()), ratings: Among(z.int()), runtimes: Among(Runtime),
    }),
  }),
]));
/** -1 stands for the longest runtime. */
export const SentChannelSchema = channelSchema(z.number().min(-1).max(10_000));
export type SentChannel = z.infer<typeof SentChannelSchema>;

/** Rows of one viewer. Who that is comes from the sign-in, so there is no place here to say it. */
export const PutMineSchema = z.object({ rows: z.array(MineRowSchema).min(1).max(MOST.rows) });
export const RemoveMineSchema = z.union([
  z.object({ kind: Kind, ids: z.array(z.string().max(100)).min(1).max(MOST.rows) }),
  z.object({ kind: Kind, all: z.literal(true) }),
]);
/** From a device that kept its own files. Only what the server never had is taken over. */
export const AddMineSchema = z.object({ rows: z.array(MineRowSchema).max(MOST.rows), channels: z.array(SentChannelSchema).max(MOST.channels) });
/** Without `shared` a channel stays as it is, and a new one is the viewer's own. */
export const SaveChannelSchema = z.object({ channel: SentChannelSchema, shared: z.boolean().optional() });
export const RemoveChannelSchema = z.object({ id: Id });

export interface ServerChannel {
  channel: SentChannel & { id: string };
  /** For everyone. */
  shared: boolean;
  /** Whoever made it, and administrators when it is for everyone. */
  mayChange: boolean;
}
export interface Mine {
  /** Another one when anything here is different. */
  version: string;
  rows: MineRow[];
  channels: ServerChannel[];
}
