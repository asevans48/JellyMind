import { join } from 'node:path';
import { ftsExtensionIn } from '@jellymind/store-duckdb';
import type { IndexItem } from '../src/index.ts';

export const ftsExtension = ftsExtensionIn(join(import.meta.dirname, '../../../vendor'));
export const item = (id: string, title: string, more: Partial<IndexItem> = {}): IndexItem => ({
  id, type: 'Movie', title, genres: [], tags: [], people: [], studios: [], overview: '', collections: [], ...more,
});
export const LIBRARY = [
  item('orbit', 'The Long Orbit', { year: 2021, genres: ['Sci-fi', 'Drama'], people: ['Mara Voss'], overview: 'A relay engineer decodes a signal from an abandoned space probe.' }),
  item('sun', 'Second Sun', { year: 2018, genres: ['Sci-fi'], overview: 'Surveyors in space map a desert world and lose the signal home.' }),
  item('ferry', 'Night Ferry', { year: 2019, genres: ['Mystery'], people: ['Mara Voss'], overview: 'A passenger vanishes between two harbours.' }),
  item('tide', 'Low Tide', { year: 2020, genres: ['Mystery'], people: ['Ivo Lind'], overview: 'A lighthouse keeper finds a passenger boat with no crew near the harbours.' }),
  item('keys', 'Spare Keys', { year: 2022, genres: ['Comedy'], overview: 'Flatmates keep locking each other out.' }),
  item('pines', 'Hollow Pines', { type: 'Series', year: 2022, genres: ['Mystery'], overview: 'A ranger reopens an old case.' }),
  item('frost', 'Frost Line', { type: 'Episode', seriesId: 'pines', seriesTitle: 'Hollow Pines', season: 1, episode: 3, overview: 'Footprints lead to the quarry.' }),
];
