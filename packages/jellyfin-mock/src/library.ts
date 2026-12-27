/** An invented library. Every title and person here is made up. */

const TICKS_PER_MINUTE = 600_000_000;
const id = (n: number) => n.toString(16).padStart(32, '0');

export const MOVIES_LIBRARY = id(0x1001);
export const SHOWS_LIBRARY = id(0x1002);
export const USER_ID = id(0x2001);

export interface MockItem {
  Id: string;
  Name: string;
  Type: 'Movie' | 'Series' | 'Episode';
  libraryId: string;
  RunTimeTicks?: number;
  ProductionYear?: number;
  Overview?: string;
  Genres?: string[];
  CommunityRating?: number;
  DateCreated: string;
  SeriesId?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
}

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

export const LIBRARY: readonly MockItem[] = [
  movie(1, 'The Long Orbit', 2021, 134, ['Sci-fi', 'Drama'], 8.1, 'A relay engineer decodes a signal from an abandoned probe.'),
  movie(2, 'Night Ferry', 2019, 112, ['Mystery', 'Thriller'], 7.4, 'A passenger vanishes between two harbours.'),
  movie(3, 'Glass Harbor', 2020, 104, ['Drama'], 7.1, 'Two sisters inherit a failing shipyard.'),
  movie(4, 'Second Sun', 2018, 121, ['Sci-fi', 'Adventure'], 7.7, 'Surveyors map a desert world with two suns.'),
  movie(5, 'Paper Lanterns', 2019, 108, ['Drama', 'Romance'], 7.9, 'A festival reunites childhood friends.'),
  movie(6, 'Spare Keys', 2022, 92, ['Comedy'], 6.8, 'Flatmates keep locking each other out.'),
  movie(7, 'Corner Bakery', 2024, 96, ['Comedy', 'Romance'], 7.0, 'Rival bakers share one oven.'),
  movie(8, 'Low Tide', 2020, 104, ['Thriller'], 7.3, 'A lighthouse keeper finds a boat with no crew.'),
  ...series(0x31, 'Hollow Pines', ['Mystery', 'Drama'], 'A ranger reopens an old case.', ['Arrival', 'The Quarry', 'Frost Line']),
  ...series(0x32, 'Signal North', ['Sci-fi'], 'An Arctic station goes quiet.', ['Icebound', 'Static', 'Thaw']),
];
