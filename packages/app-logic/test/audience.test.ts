import { expect, it } from 'vitest';
import { audienceOf } from '../src/index.ts';

it.each([
  [0, ['TV-Y', 'TV-Y7', 'TV-Y7-FV', 'TV-G', 'G', 'U', 'L', '0', 'FSK 0', 'DE-0']],
  [1, ['PG', 'TV-PG', 'tv-pg', 'TV-PG-DL', '6', 'FSK 6', 'FSK-6', '10', 'gb/PG']],
  [2, ['PG-13', 'TV-14', 'TV-14-DLSV', '14+', '12', '12A', '-12', 'FSK 12', 'DE-12', '14A', 'M', 'R13']],
  [3, ['R', 'Rated R', 'TV-MA', 'TV-MA (LS)', 'NC-17', '18+', '18', '16', 'FR-16', 'FSK 18', 'NL:16', 'R 18+', 'MA 15+', 'X']],
  [undefined, [undefined, '', ' ', 'NR', 'Not Rated', 'Unrated', 'Approved', 'Passed', '14 rabbits', '99', '1999', 'TV-', 'TV-GX', 'Exempt', '?']],
] as const)('%s', (band, labels) => {
  for (const label of labels) expect([label, audienceOf(label)]).toEqual([label, band]);
});
