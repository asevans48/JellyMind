import { JellyfinError } from '@jellymind/jellyfin';

/** Shown to the viewer as it is. */
export class Friendly extends Error {}

/** The server refused the sign-in, so there is no use in trying it again. */
export const refused = (e: unknown): boolean => e instanceof JellyfinError && (e.status === 401 || e.status === 403);
/** Nobody answered, so trying again later may help. */
export const unanswered = (e: unknown): boolean => e instanceof JellyfinError && e.status === undefined;

/** What went wrong, for the viewer. Never holds what was sent. */
export function explain(e: unknown): string {
  if (e instanceof Friendly) return e.message;
  if (e instanceof JellyfinError) {
    if (refused(e)) return 'Jellyfin did not accept that';
    return e.status === undefined ? 'Jellyfin could not be reached' : `Jellyfin answered with an error (${e.status})`;
  }
  const { name, message } = (e ?? {}) as { name?: string; message?: string };
  if (name === 'UnreviewedServerVersion') return `JellyMind does not know this version of Jellyfin yet. ${message ?? ''}`.trim();
  if (name === 'ReadOnlyViolation') return 'Read-only stopped that. Nothing was changed on Jellyfin';
  // Plain errors come from JellyMind's own code and are sentences. Others come from the engine, for programmers.
  return name === 'Error' && message ? message : 'Something went wrong. Try again';
}
