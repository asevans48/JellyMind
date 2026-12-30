/** An invented library. Every title and person here is made up. */

const TICKS_PER_MINUTE = 600_000_000;
const id = (n: number) => n.toString(16).padStart(32, '0');

export const MOVIES_LIBRARY = id(0x1001);
export const SHOWS_LIBRARY = id(0x1002);
export const USER_ID = id(0x2001);
export const OTHER_USER_ID = id(0x2002);
/** Has parental limits. */
export const CHILD_USER_ID = id(0x2003);
export const COLLECTIONS_LIBRARY = id(0x1003);
export const PLAYLISTS_FOLDER = id(0x1004);

export interface MockItem {
  Id: string;
  Name: string;
  Type: 'Movie' | 'Series' | 'Episode';
  libraryId: string;
  RunTimeTicks?: number;
  ProductionYear?: number;
  Overview?: string;
  Genres?: string[];
  Tags?: string[];
  CommunityRating?: number;
  /** Who it is for. The server leaves it out where nobody filled it in. */
  OfficialRating?: string;
  People?: { Name: string; Type: string; Role?: string }[];
  DateCreated: string;
  SeriesId?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
}

/** A collection or playlist. A playlist has an owner, and only the owner may see it. */
export interface MockList {
  Id: string;
  Name: string;
  Type: 'BoxSet' | 'Playlist';
  owner?: string;
  items: string[];
}

/** Somebody who can sign in. */
export interface MockUser {
  id: string;
  username: string;
  password: string;
  /** Titles this user may not see, episodes of a hidden series included. */
  hidden: ReadonlySet<string>;
  /** Libraries this user may open. All of them without it. */
  libraries?: readonly string[] | undefined;
}

/** What each kind of clip in the table "Fire TV: what the Vega test app showed" looks like in item data. Only `file` is missing. */
const clip = (container: string, video: Record<string, unknown>, sound: Record<string, unknown>) => ({
  container, seconds: 60,
  streams: [
    { Type: 'Video', Index: 0, Width: 1280, Height: 720, BitDepth: 8, IsInterlaced: false, ...video },
    { Type: 'Audio', Index: 1, Channels: 2, IsDefault: true, ...sound },
    { Type: 'Subtitle', Index: 2, Codec: 'subrip' },
  ],
});
const [H264, HEVC, AAC, AC3] = [{ Codec: 'h264' }, { Codec: 'hevc', CodecTag: 'hvc1' }, { Codec: 'aac' }, { Codec: 'ac3' }];
/** ffprobe's name for the family that MP4 belongs to, which is what Jellyfin keeps. */
const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
export const CLIPS = {
  'MP4, H.264 + AAC': clip(MP4, H264, AAC), 'MP4, HEVC + AAC': clip(MP4, HEVC, AAC), 'MKV, H.264 + AAC': clip('mkv,webm', H264, AAC),
  'MP4, H.264 + AC-3': clip(MP4, H264, AC3), 'MKV, H.264 + AC-3': clip('mkv,webm', H264, AC3), 'MKV, MPEG-2 + AC-3': clip('mkv,webm', { Codec: 'mpeg2video', IsInterlaced: true }, AC3),
} as const;

export interface UserData {
  PlaybackPositionTicks: number;
  PlayCount: number;
  IsFavorite: boolean;
  Played: boolean;
  LastPlayedDate?: string;
  Rating?: number;
}

const movie = (
  n: number, Name: string, year: number, minutes: number, genres: string[], rating: number, overview: string,
): MockItem => ({
  Id: id(n), Name, Type: 'Movie', libraryId: MOVIES_LIBRARY, ProductionYear: year,
  RunTimeTicks: minutes * TICKS_PER_MINUTE, Genres: genres, CommunityRating: rating, Overview: overview,
  DateCreated: new Date(Date.UTC(2026, 0, n % 28 || 1)).toISOString(),
});

const series = (n: number, name: string, genres: string[], overview: string, episodes: string[]): MockItem[] => [
  {
    Id: id(n), Name: name, Type: 'Series', libraryId: SHOWS_LIBRARY, ProductionYear: 2022, Genres: genres,
    CommunityRating: 7.8, Overview: overview, DateCreated: '2026-01-05T00:00:00.000Z',
  },
  ...episodes.map((title, i): MockItem => ({
    Id: id(n * 0x100 + i + 1), Name: title, Type: 'Episode', libraryId: SHOWS_LIBRARY, SeriesId: id(n),
    SeriesName: name, ParentIndexNumber: 1, IndexNumber: i + 1, RunTimeTicks: 48 * TICKS_PER_MINUTE,
    Overview: `Episode ${i + 1} of ${name}.`, DateCreated: '2026-01-05T00:00:00.000Z',
  })),
];

const CAST: Record<string, string[]> = {
  'The Long Orbit': ['Mara Voss', 'Teo Lindqvist'], 'Night Ferry': ['Mara Voss', 'Ivo Harrow'], 'Low Tide': ['Ivo Harrow'], 'Monolith Nine': ['Teo Lindqvist'],
};
const TAGS: Record<string, string[]> = { 'Second Sun': ['desert', 'space western'], 'Late Shift': ['petrol station', 'nuclear war'], 'Copper Wire': ['heist', 'neo-noir', 'mystery'] };
/** The rest have none. */
const RATINGS: Record<string, string> = {
  'The Long Orbit': 'PG-13', 'Night Ferry': 'PG-13', 'Second Sun': 'PG', 'Paper Lanterns': 'PG', 'Spare Keys': 'PG-13', 'Corner Bakery': 'PG', 'Low Tide': 'R', 'Velvet Circuit': 'R',
  'Winter Observatory': 'PG-13', 'Fern Valley': 'PG', 'Monolith Nine': 'PG-13', 'Copper Wire': 'R', 'Two Desk Lamps': 'NR', 'Late Shift': 'R', 'Kite Season': 'G', 'Cold Pier': 'PG-13', Raincheck: 'PG-13',
  'Hollow Pines': 'TV-14', 'Signal North': 'TV-14',
};
const rated = (i: MockItem): MockItem => (RATINGS[i.Name] ? { ...i, OfficialRating: RATINGS[i.Name] ?? '' } : i);
const withTags = (i: MockItem): MockItem => (TAGS[i.Name] ? { ...i, Tags: TAGS[i.Name] ?? [] } : i);
const withCast = (i: MockItem): MockItem =>
  CAST[i.Name] ? { ...i, People: (CAST[i.Name] ?? []).map((Name) => ({ Name, Type: 'Actor', Role: 'Lead' })) } : i;

export const LIBRARY: readonly MockItem[] = [
  movie(1, 'The Long Orbit', 2021, 134, ['Sci-fi', 'Drama'], 8.1, 'A relay engineer decodes a signal from an abandoned probe.'),
  movie(2, 'Night Ferry', 2019, 112, ['Mystery', 'Thriller'], 7.4, 'A passenger vanishes between two harbours.'),
  movie(3, 'Glass Harbor', 2020, 104, ['Drama'], 7.1, 'Two sisters inherit a failing shipyard.'),
  movie(4, 'Second Sun', 2018, 121, ['Sci-fi', 'Adventure'], 7.7, 'Surveyors map a desert world with two suns.'),
  movie(5, 'Paper Lanterns', 2019, 108, ['Drama', 'Romance'], 7.9, 'A festival reunites childhood friends.'),
  movie(6, 'Spare Keys', 2022, 92, ['Comedy'], 6.8, 'Flatmates keep locking each other out.'),
  movie(7, 'Corner Bakery', 2024, 96, ['Comedy', 'Romance'], 7.0, 'Rival bakers share one oven.'),
  movie(8, 'Low Tide', 2020, 104, ['Thriller'], 7.3, 'A lighthouse keeper finds a boat with no crew.'),
  movie(9, 'Velvet Circuit', 2016, 97, ['Sci-fi', 'Thriller'], 7.6, 'A courier carries a memory that is not hers.'),
  movie(10, 'Winter Observatory', 2023, 121, ['Drama', 'Mystery'], 8.0, 'One night shift, one light that should not be there.'),
  movie(11, 'Fern Valley', 2018, 114, ['Drama', 'Family'], 7.2, 'A botanist raises her brother in the hills.'),
  movie(12, 'Monolith Nine', 2024, 138, ['Sci-fi', 'Mystery'], 8.3, 'Nine stones, and the ninth is new.'),
  movie(13, 'Copper Wire', 2017, 102, ['Crime', 'Thriller'], 7.5, 'An electrician finds a second set of plans.'),
  movie(14, 'Two Desk Lamps', 2019, 101, ['Romance', 'Drama'], 6.9, 'Night-shift strangers share an office.'),
  movie(15, 'Late Shift', 2016, 88, ['Comedy', 'Crime'], 7.1, 'The worst heist at the quietest petrol station.'),
  movie(16, 'Kite Season', 2021, 99, ['Family', 'Adventure'], 7.8, 'A coastal town fights over the wind.'),
  movie(17, 'Cold Pier', 2015, 111, ['Mystery', 'Thriller'], 7.7, 'Divers find a door on the sea bed.'),
  movie(18, 'Raincheck', 2018, 94, ['Romance', 'Comedy'], 6.6, 'A first date, postponed eleven times.'),
  ...series(0x31, 'Hollow Pines', ['Mystery', 'Drama'], 'A ranger reopens an old case.', ['Arrival', 'The Quarry', 'Frost Line']),
  ...series(0x32, 'Signal North', ['Sci-fi'], 'An Arctic station goes quiet.', ['Icebound', 'Static', 'Thaw']),
].map(withCast).map(withTags).map(rated);

const rating = (all: MockItem[], OfficialRating: string): MockItem[] => all.map((i) => (i.Type === 'Series' ? { ...i, OfficialRating } : i));
/**
 * Shows and movies for channels: sitcoms, and cartoons for children and for adults that are described in much the
 * same words. Not in the library until a test adds them to `titles`.
 */
export const SITCOMS: readonly MockItem[] = [
  ...rating(series(0x41, 'Five to a Bathroom', ['Comedy'], 'A tired couple raise three children in a small town, and nothing at home or at work goes to plan.', ['Hot Water', 'Snow Day']), 'TV-PG'),
  ...rating(series(0x42, 'The Branch', ['Comedy'], 'The staff of a small paper office put up with a boss who thinks he is their friend.', ['Stocktaking', 'Fire Drill']), 'TV-14'),
  ...rating(series(0x43, 'Shared Driveway', ['Comedy'], 'Two families in a small town share a driveway, a barbecue and far too much of each other at home.', ['Bins', 'The Fence']), 'TV-PG'),
  ...rating(series(0x44, 'Town Hall', ['Comedy'], 'The staff of a small town office try to fill in a pit while their boss tries to do nothing.', ['The Pit', 'Minutes']), 'TV-14'),
  ...rating(series(0x45, 'Agent Mallard', ['Comedy', 'Action', 'Adventure', 'Animation'], 'The staff of a spy office put up with a vain agent, his mother who is their boss, and each other.', ['Cover Blown', 'Expenses']), 'TV-MA'),
  ...rating(series(0x46, 'Hey Marvin!', ['Animation', 'Comedy', 'Drama', 'Family'], 'A boy in a small town lives with his grandparents and helps his friends at home and at school.', ['Front Steps', 'Field Trip']), 'TV-Y7'),
  { ...movie(0x47, 'Staff Party', 2016, 105, ['Comedy'], 6.2, 'The staff of an office throw a party that their boss has forbidden, and nothing goes to plan.'), OfficialRating: 'R' },
  { ...movie(0x48, 'Full House Rules', 2010, 98, ['Comedy', 'Family'], 6.4, 'A tired couple take three children and a dog on a holiday where nothing goes to plan.'), OfficialRating: 'PG' },
];

const byName = (...names: string[]) => names.map((n) => LIBRARY.find((i) => i.Name === n)?.Id ?? '');
/** What the child may not see: a movie from a collection, one with a shared cast, and a whole series. */
export const RESTRICTED: ReadonlySet<string> = new Set(byName('Night Ferry', 'Low Tide', 'Copper Wire', 'Hollow Pines'));
export const LISTS: readonly MockList[] = [
  { Id: id(0x3001), Name: 'Lost at Sea', Type: 'BoxSet', items: byName('Night Ferry', 'Low Tide', 'Cold Pier', 'Glass Harbor') },
  { Id: id(0x3002), Name: 'Deep Space [Smart]', Type: 'BoxSet', items: byName('Second Sun', 'The Long Orbit', 'Monolith Nine') },
  { Id: id(0x4101), Name: 'Friday Night [Smart]', Type: 'Playlist', owner: USER_ID, items: byName('Late Shift', 'Arrival', 'Icebound', 'Spare Keys') },
  { Id: id(0x4102), Name: 'Somebody else', Type: 'Playlist', owner: OTHER_USER_ID, items: byName('Raincheck') },
];
