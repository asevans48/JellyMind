import { JellyfinError, PlaybackRefused, type Refusal } from '@jellymind/jellyfin';

/** Shown to the viewer as it is. */
export class Friendly extends Error {}

/** The server refused the sign-in, so there is no use in trying it again. */
export const refused = (e: unknown): boolean => e instanceof JellyfinError && (e.status === 401 || e.status === 403);
/** Nobody answered, so trying again later may help. */
export const unanswered = (e: unknown): boolean => e instanceof JellyfinError && e.status === undefined;

const REFUSED: Record<Refusal, string> = {
  'not-allowed': 'This has to be converted for your television, and your Jellyfin account may not do that. Whoever runs your Jellyfin server can allow it',
  'no-way': 'Jellyfin has no way to play this on a television',
  'not-examined': 'Jellyfin has not looked into the file of this title yet, so it cannot be played',
};
/** Trying again would end the same way. */
export const hopeless = (e: unknown): boolean => e instanceof PlaybackRefused;

/** What went wrong, for the viewer. Never holds what was sent. */
export function explain(e: unknown): string {
  if (e instanceof Friendly) return e.message;
  if (e instanceof PlaybackRefused) return REFUSED[e.reason];
  if (e instanceof JellyfinError) {
    if (e.code === 'ERR_REDIRECTED') return 'Jellyfin sent this somewhere else, so JellyMind stopped. Use the address where Jellyfin itself answers';
    if (refused(e)) return 'Jellyfin did not accept that';
    return e.status === undefined ? 'Jellyfin could not be reached' : `Jellyfin answered with an error (${e.status})`;
  }
  const { name, message } = (e ?? {}) as { name?: string; message?: string };
  if (name === 'UnreviewedServerVersion') return `JellyMind does not know this version of Jellyfin yet. ${message ?? ''}`.trim();
  if (name === 'ReadOnlyViolation') return 'Read-only stopped that. Nothing was changed on Jellyfin';
  // Plain errors come from JellyMind's own code and are sentences. Others come from the engine, for programmers.
  return name === 'Error' && message ? message : 'Something went wrong. Try again';
}
