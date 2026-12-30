import { Friendly } from './problems.ts';

/** Where a JellyMind server listens unless its settings say otherwise. */
const USUAL_PORT = 8765;

/** What to try for an address as it was typed, best first. Typing is slow with a remote, so much can be left out. */
export function addressesOf(typed: string): string[] {
  const text = typed.trim().replace(/\s+/g, '');
  const named = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(named ? text : `http://${text}`);
  } catch {
    throw new Friendly('That is not an address. It looks like media-box:8765 or 192.168.1.20:8765');
  }
  // A name and password in the address would be shown on the screen, and are not how one signs in.
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Friendly('That is not an address. It looks like media-box:8765 or 192.168.1.20:8765');
  const plain = (u: URL) => `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  const given = plain(url);
  if (named || url.port || /:\d+(\/|$)/.test(text)) return [given];
  url.port = String(USUAL_PORT);
  return [plain(url), given];
}
