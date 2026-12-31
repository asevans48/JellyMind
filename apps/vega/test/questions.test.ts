import { expect, it } from 'vitest';
import { askClear, askDelete, askForget } from '../src/logic/questions.ts';

it('says honestly what becomes of the history, for all of it and for one title', () => {
  const [film, show] = [{ title: 'Low Tide', type: 'Movie' }, { title: 'Signal North', type: 'Series' }] as const;
  for (const ask of [(r: boolean) => askClear('3 titles', r), (r: boolean) => askForget(film, r)]) {
    expect(ask(true)).toMatch(/are cleared on your JellyMind server only\. Jellyfin keeps its own\.$/);
    expect(ask(false)).toMatch(/are removed from your Jellyfin account, for all your devices\. They cannot be brought back\.$/);
  }
  expect(askClear('3 titles', true)).toMatch(/^Clear 3 titles from your history\? /);
  expect(askForget(film, true)).toMatch(/^Take “Low Tide” out of your history\? /);
  expect(askForget(show, true)).toMatch(/^Take “Signal North” and all its episodes out of your history\? /);
});
it('names the channel, and who loses it', () => {
  expect(askDelete({ title: 'Winter', shared: false })).toMatch(/^Delete the channel “Winter”\? It goes from all your devices/);
  expect(askDelete({ title: 'Winter', shared: true })).toMatch(/for everyone on your JellyMind server/);
});
