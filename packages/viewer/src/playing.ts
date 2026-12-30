import { episodeCode, facts, type Card } from '@jellymind/app-logic';
import type { JellyfinClient } from '@jellymind/jellyfin';
import type { LibraryService } from './library.ts';

type Item = Awaited<ReturnType<LibraryService['item']>>;
type Source = NonNullable<Item['MediaSources']>[number];
type Stream = NonNullable<Source['MediaStreams']>[number];

/** What a player shows about a title and where it starts, however the video itself is then had. */
export interface ToPlay {
  itemId: string;
  /** The show, for an episode. */
  title: string;
  /** Which episode. Empty for a movie. */
  subtitle: string;
  duration: number;
  startAt: number;
  /** The file Jellyfin lists first, if it has looked into one. */
  source: Source | undefined;
  streams: Stream[];
  intro?: { start: number; end: number };
  creditsAt?: number;
  /** The next episode. */
  next?: Card;
}

export async function toPlay(client: JellyfinClient, library: LibraryService, id: string, options: { fromStart?: boolean } = {}): Promise<ToPlay> {
  const { card } = await library.details(id);
  const item = await library.item(id);
  const source = item.MediaSources?.[0];
  const segments = await client.segments(id).catch(() => []);
  const intro = segments.find((s) => s.type === 'Intro');
  const outro = segments.find((s) => s.type === 'Outro');
  const episodes = item.SeriesId ? (await library.episodes(item.SeriesId)).map((e) => library.card(e)) : [];
  const next = episodes[episodes.findIndex((e) => e.id === id) + 1];
  return {
    itemId: id,
    title: card.seriesTitle ?? card.title,
    subtitle: card.seriesTitle ? facts(episodeCode(card), card.title) : '',
    duration: (source?.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 1e7,
    startAt: options.fromStart ? 0 : card.position,
    source,
    streams: source?.MediaStreams ?? [],
    ...(intro ? { intro: { start: intro.start, end: intro.end } } : {}),
    ...(outro ? { creditsAt: outro.start } : {}),
    ...(next ? { next } : {}),
  };
}
/** What a sound track or subtitle is called. `at` is its place among those of its kind. */
export const trackLabel = (s: Stream, at: number): string => s.DisplayTitle || s.Language || `Track ${at + 1}`;
