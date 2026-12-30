import { VideoPlayer } from '@amazon-devices/react-native-w3cmedia';
import type { PlaybackPlan } from '@jellymind/jellyfin';
import { withoutQuotes } from '../logic/film.ts';
import type { Happening, Show, Showing } from '../logic/player.ts';

const EVENTS: Record<string, Happening> = { seeked: 'landed', ended: 'ended', error: 'failed', pause: 'paused', playing: 'playing' };

/**
 * Vega's own player, one for each plan. Its error texts and its address are never passed on: the address of a stream
 * holds the viewer's token.
 */
export function showOn(surface: Promise<string>): Show {
  return async (plan: PlaybackPlan, happened: (what: Happening) => void): Promise<Showing> => {
    const at = await surface;
    const video = new VideoPlayer();
    await video.initialize();
    for (const [name, what] of Object.entries(EVENTS)) video.addEventListener(name, () => happened(what));
    // Neither kind of address begins there by itself. Before this moment a jump is lost.
    video.addEventListener('loadedmetadata', () => {
      if (plan.start > 0) video.currentTime = plan.start;
    });
    video.setSurfaceHandle(at);
    video.autoplay = true;
    if (plan.kind === 'file') video.setSrcWithCustomHeaders(plan.url, { Authorization: withoutQuotes(plan.authorization) });
    else video.src = plan.url;
    return {
      play: () => void video.play().catch(() => {}),
      pause: () => video.pause(),
      jump: (to) => {
        video.currentTime = to;
      },
      get time() {
        return video.currentTime;
      },
      get paused() {
        return video.paused;
      },
      close: async () => {
        video.pause();
        video.clearSurfaceHandle(at);
        await video.deinitialize();
      },
    };
  };
}
