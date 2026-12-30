import { JellyfinClient, JellyfinError } from '@jellymind/jellyfin';
import { jellyfinBehind } from '@jellymind/viewer';
import { addressesOf } from './address.ts';
import { Friendly, refused, unanswered } from './problems.ts';

/** A JellyMind server, and the Jellyfin server it says it belongs to. */
export interface FoundServer {
  url: string;
  jellyfin: { address: string; id: string; name: string };
}
/** What is kept so that the next start needs no signing in. */
export interface Connection {
  server: FoundServer;
  userId: string;
  username: string;
  token: string;
  readOnly: boolean;
}
export interface Device {
  id: string;
  version: string;
}

const NOT_REACHED = 'The JellyMind server could not be reached';
export const NOT_THERE = 'That server could not be reached. Check the address, and that the JellyMind server is running';

/** Asks the server at the address that was typed which Jellyfin stands behind it. */
export async function findServer(typed: string): Promise<FoundServer> {
  let problem: unknown;
  for (const url of addressesOf(typed)) {
    try {
      const { address, id, name } = await jellyfinBehind(url);
      return { url, jellyfin: { address: address.replace(/\/+$/, ''), id, name } };
    } catch (e) {
      const said = (e as Error).message;
      // Whoever did answer says more than an address where nobody is.
      if (problem === undefined || (problem as Error).message === NOT_REACHED) problem = e;
      if (said.includes('older version')) break;
    }
  }
  const said = (problem as Error).message;
  if (said === NOT_REACHED) throw new Friendly(NOT_THERE);
  if (said.includes('older version')) throw new Friendly('That JellyMind server is an older version. Update it, and then try again');
  if (said === 'That is not a JellyMind server') throw new Friendly('Something answered at that address, but it is not a JellyMind server');
  throw problem;
}

/** For signing in and nothing else. It may not change anything in the library, whatever is chosen for later. */
const signingIn = (server: FoundServer, device: Device) => new JellyfinClient(
  { url: server.jellyfin.address, readOnly: true, allowTranscode: false, allowSignIn: true },
  { deviceId: device.id, deviceName: 'JellyMind on Fire TV', version: device.version },
);
/** For everything after that. A television cannot convert video itself, so it may ask Jellyfin to. */
export const clientFor = (c: Connection, device: Device): JellyfinClient => new JellyfinClient(
  { url: c.server.jellyfin.address, userId: c.userId, username: c.username, apiKey: c.token, readOnly: c.readOnly, allowTranscode: true, allowSignIn: false },
  { deviceId: device.id, deviceName: 'JellyMind on Fire TV', version: device.version },
);

/** Looks before anything is sent: a version that was reviewed, and the server that the JellyMind server means. */
async function checked(server: FoundServer, device: Device): Promise<JellyfinClient> {
  const client = signingIn(server, device);
  try {
    await client.checkVersion();
    if ((await client.serverInfo()).Id !== server.jellyfin.id) {
      throw new Friendly('At the address your JellyMind server gives is another Jellyfin server than its own. Its settings name the address');
    }
  } catch (e) {
    if (unanswered(e)) throw new Friendly(`Your JellyMind server answered, but its Jellyfin server could not be reached at ${server.jellyfin.address}`);
    throw e;
  }
  return client;
}
const signedIn = (client: JellyfinClient, server: FoundServer, name: string): Omit<Connection, 'readOnly'> =>
  ({ server, userId: client.userId, username: client.username ?? name, token: client.accessToken });

export async function signIn(server: FoundServer, device: Device, username: string, password: string): Promise<Omit<Connection, 'readOnly'>> {
  const client = await checked(server, device);
  try {
    await client.signIn(username, password);
  } catch (e) {
    if (refused(e)) throw new Friendly('Jellyfin did not accept that name and password');
    throw e;
  }
  return signedIn(client, server, username);
}

const ASK_EVERY_MS = 2000;
/** Jellyfin forgets a code after ten minutes, so a new one is shown before that. */
const CODE_LASTS_MS = 8 * 60_000;
/** Waited out: a home network drops now and then. */
const SILENCES = 5;

export interface QuickConnectOptions {
  /** To be shown. Called again when the code is replaced. */
  code(code: string): void;
  /** The viewer went on to something else. */
  over: AbortSignal;
  everyMs?: number;
}
/** Shows a code until it is approved somewhere else. Undefined when it was given up. */
export async function quickConnect(server: FoundServer, device: Device, o: QuickConnectOptions): Promise<Omit<Connection, 'readOnly'> | undefined> {
  const client = await checked(server, device);
  while (!o.over.aborted) {
    const { code, secret } = await client.quickConnectStart().catch((e: unknown) => {
      if (refused(e)) throw new Friendly('Quick Connect is turned off on this Jellyfin server. Sign in with your name and password');
      throw e;
    });
    if (o.over.aborted) return undefined;
    o.code(code);
    let silent = 0;
    for (const until = Date.now() + CODE_LASTS_MS; Date.now() < until;) {
      await new Promise((r) => setTimeout(r, o.everyMs ?? ASK_EVERY_MS));
      if (o.over.aborted) return undefined;
      try {
        const approved = await client.quickConnectApproved(secret);
        silent = 0;
        if (!approved) continue;
      } catch (e) {
        // Forgotten, as after a restart of the server.
        if (e instanceof JellyfinError && e.status === 404) break;
        if (!unanswered(e) || ++silent > SILENCES) throw e;
        continue;
      }
      if (o.over.aborted) return undefined;
      await client.quickConnectFinish(secret);
      return signedIn(client, server, 'You');
    }
  }
  return undefined;
}
