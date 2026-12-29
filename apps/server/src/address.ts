/** Which Jellyfin server this one belongs to. No more than Jellyfin itself tells anyone. */
export interface JellyfinForApps { address: string; id: string; name: string }

export function isLoopback(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '::1';
}

/**
 * The address an app should use for Jellyfin. One that only works on this machine is of no use to a TV. Jellyfin is
 * then on this machine too, so it is found where the app found JellyMind (`asked`, the Host header), at Jellyfin's own port.
 */
export function addressFor(jellyfin: string, asked: string | undefined): string {
  if (!isLoopback(jellyfin) || !asked || !/^[\w.:[\]-]+$/.test(asked) || !URL.canParse(`http://${asked}`)) return jellyfin;
  const url = new URL(jellyfin);
  url.hostname = new URL(`http://${asked}`).hostname;
  return url.href.replace(/\/+$/, '');
}
