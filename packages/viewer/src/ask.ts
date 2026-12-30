import { z } from 'zod';

export type Ask = <T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal, wait?: number) => Promise<T>;
/** Asks a JellyMind server as this viewer. What goes wrong is said in a sentence, or is an error of the network. */
export const askAs = (url: string, who: { token: string; userId: string }, closed?: AbortSignal): Ask => {
  const headers = { Authorization: `Bearer ${who.token}`, 'X-JellyMind-User': who.userId, 'Content-Type': 'application/json' };
  return async <T>(method: 'GET' | 'POST', route: string, body?: unknown, signal?: AbortSignal, wait = 15_000): Promise<T> => {
    const response = await fetch(`${url}/v1/${route}`, {
      method, headers, redirect: 'error', ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
      signal: AbortSignal.any([AbortSignal.timeout(wait), ...(closed ? [closed] : []), ...(signal ? [signal] : [])]),
    });
    const reply = (await response.json().catch(() => ({}))) as { ok?: T; problem?: string };
    if (!response.ok || !('ok' in reply)) throw new Error(reply.problem ?? 'That is not a JellyMind server');
    // JSON has no undefined, so "nothing" arrives as null.
    return (reply.ok ?? undefined) as T;
  };
};
const KEEP_WAIT_MS = 8000;
const Behind = z.object({ ok: z.object({ address: z.url({ protocol: /^https?$/ }).refine((u) => !new URL(u).username), id: z.string().min(1), name: z.string() }) });
/** Which Jellyfin server a JellyMind server belongs to. It tells anyone, so nothing is sent. */
export async function jellyfinBehind(url: string): Promise<z.output<typeof Behind>['ok']> {
  let response: Response;
  try {
    response = await fetch(`${url}/v1/jellyfin`, { redirect: 'error', signal: AbortSignal.timeout(KEEP_WAIT_MS) });
  } catch (e) {
    throw new Error('The JellyMind server could not be reached', { cause: e });
  }
  const reply: unknown = await response.json().catch(() => undefined);
  const said = Behind.safeParse(reply);
  if (said.success) return said.data.ok;
  // One from before this question asks for a sign-in instead.
  if (response.status === 401 && typeof (reply as { problem?: unknown } | undefined)?.problem === 'string') throw new Error('That JellyMind server is an older version. Update it, or sign in with the address of Jellyfin');
  throw new Error('That is not a JellyMind server');
}
/** The same for what the server keeps for the viewer. */
export const keepAs = (url: string, who: { token: string; userId: string }): Ask => {
  const ask = askAs(url, who);
  return async (method, route, body, signal, wait = KEEP_WAIT_MS) => {
    try {
      return await ask(method, route, body, signal, wait);
    } catch (e) {
      const { name, message } = e as Error;
      // Its own answers are plain errors. Those of the network have names.
      if (name !== 'Error') throw new Error(method === 'GET' ? 'The JellyMind server could not be reached' : 'The JellyMind server could not be reached, so that was not saved', { cause: e });
      if (message === 'No such route') throw new Error('That JellyMind server is an older version. Update it first', { cause: e });
      throw e;
    }
  };
};
