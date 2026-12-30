import { related, type Card } from '@jellymind/app-logic';
import type { LibraryService } from '@jellymind/viewer';

/**
 * What to start once a title is over and nothing else is queued: a movie like the movie, or a show
 * like the show, at its first unwatched episode. Not something already watched while there is a choice.
 */
export async function afterTitle(library: LibraryService, similar: (id: string) => Promise<string[]>, id: string): Promise<Card | undefined> {
  const item = library.card(await library.item(id));
  const about = item.seriesId ?? id;
  const type = item.type === 'Movie' ? 'Movie' : 'Series';
  const titles = (await library.view()).titles;
  const byId = new Map(titles.map((c) => [c.id, c]));
  const self = byId.get(about);
  // The index may still be starting. Shared genres are the next best guide.
  const alike = (await similar(about).catch((): string[] => [])).flatMap((s) => byId.get(s) ?? []);
  const order = [...alike, ...(self ? related(titles, self, 30) : [])]
    .filter((c, i, all) => c.type === type && c.id !== about && !c.hidden && all.findIndex((o) => o.id === c.id) === i);
  const choices = [...order.filter((c) => !c.played && !c.position), ...order.filter((c) => !c.played && c.position), ...order.filter((c) => c.played)];
  if (type === 'Movie') return choices[0];
  for (const show of choices.slice(0, 5)) {
    const episodes = (await library.episodes(show.id)).map((e) => library.card(e));
    const first = episodes.find((e) => !e.played) ?? episodes[0];
    if (first) return first;
  }
  return undefined;
}
