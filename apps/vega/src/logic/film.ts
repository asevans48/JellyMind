import type { Card } from '@jellymind/app-logic';
import { FIRE_TV, type JellyfinClient, type PlaybackPlan } from '@jellymind/jellyfin';
import { afterTitle, toPlay, trackLabel, type LibraryService, type OnChannel, type ToPlay } from '@jellymind/viewer';

/** One that can be chosen. `index` is what Jellyfin calls it. */
export interface Track { index: number; label: string }
/** What was chosen. Without a sound Jellyfin picks one by the viewer's settings. Null for no subtitles. */
export interface Choice { sound?: number | undefined; subtitle: number | null }
export type Moment = 'start' | 'tick' | 'stop';

/** What a channel plays, by its place on it, and the name of the channel. */
export interface OnAir extends OnChannel { title: string }
/** What comes after a title on a channel. */
export interface Following { card: Card; on: OnAir }
/** Everything the player needs to know and do about one title. Whoever draws the video sees only the plan. */
export interface Film extends Pick<ToPlay, 'itemId' | 'title' | 'subtitle' | 'duration' | 'startAt' | 'intro' | 'creditsAt' | 'next'> {
  sounds: Track[];
  subtitles: Track[];
  /** Asks Jellyfin how to play it from there. With `before`, that one is given up, and whatever it converts is ended first. */
  plan(start: number, choice: Choice, before?: PlaybackPlan): Promise<PlaybackPlan>;
  /** Nothing more will be asked of this plan. The player must have stopped. */
  done(plan: PlaybackPlan): Promise<void>;
  /** On Jellyfin, or where changes are kept while Jellyfin may not be changed. */
  record(position: number, moment: Moment, plan: PlaybackPlan): Promise<void>;
  /** What to suggest when no episode follows. */
  after(): Promise<Card | undefined>;
  /** Only while a channel plays. */
  channel?: {
    title: string;
    /** What it plays next. True once this title has begun, and again once it is over. */
    follows(): Promise<Following[]>;
  };
}

export interface FilmOptions {
  fromStart?: boolean;
  similar(id: string): Promise<string[]>;
}
export async function openFilm(client: JellyfinClient, library: LibraryService, id: string, { similar, ...options }: FilmOptions): Promise<Film> {
  const { streams, source: _, ...about } = await toPlay(client, library, id, options);
  const tracks = (type: string, outside: boolean): Track[] => streams.filter((s) => s.Type === type && (outside || !s.IsExternal))
    .flatMap((s, at) => (s.Index === undefined ? [] : [{ index: s.Index, label: trackLabel(s, at) }]));
  const stop = async (plan: PlaybackPlan) => {
    if (plan.kind === 'stream') await client.stopConversion(plan.playSessionId);
  };
  return {
    ...about,
    sounds: tracks('Audio', false),
    // Jellyfin draws them in, so one in a file of its own is as good.
    subtitles: tracks('Subtitle', true),
    plan: async (start, { sound, subtitle }, before) => {
      const change = { start, audioIndex: sound, subtitleIndex: subtitle };
      const plan = before ? await client.changePlayback(before, FIRE_TV, change) : await client.playback(id, FIRE_TV, change);
      if (plan.kind === 'file') await client.checkFile(plan);
      return plan;
    },
    done: stop,
    record: async (position, moment, plan) => {
      const method = plan.kind === 'file' ? 'DirectPlay' : plan.work === 'repackaged' ? 'DirectStream' : 'Transcode';
      await library.record(id, position, about.duration, moment, { session: plan.playSessionId, method });
    },
    after: () => afterTitle(library, similar, id),
  };
}

/**
 * Vega's player puts a backslash before every quote in a header, and then Jellyfin cannot read the token. It reads
 * values without quotes just as well, as long as they hold no comma: the client writes those as %2C.
 */
export const withoutQuotes = (authorization: string) => authorization.replaceAll('"', '');
