import type { Role } from '../../src/shift.ts';

/**
 * The load test only ever talks to what it started itself, on this machine. Every address goes through here before it is
 * used or written in the server's settings, so a wrong one cannot point it at a real Jellyfin or AI server.
 */
export function onlyLoopback(address: string): string {
  const { protocol, hostname, username, password } = URL.canParse(address) ? new URL(address) : { protocol: '', hostname: '', username: '', password: '' };
  // Not "localhost" either: what a name leads to is decided elsewhere.
  if (protocol !== 'http:' || hostname !== '127.0.0.1' || username || password) throw new Error('The load test refuses every address except http://127.0.0.1, because it is only for what it started itself');
  return address;
}

/** The environment without anything that could name another server, a proxy included. */
export const cleanEnvironment = (env: Record<string, string | undefined> = process.env): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !/^JELLYMIND_|_PROXY$|^NODE_OPTIONS$/i.test(k)));

export interface Settings {
  jellyfin: string;
  ai?: string | undefined;
  port: number;
  apiKey: string;
  username: string;
  copyEveryHours: number;
  /** For one of several processes. The database is one that the test made for itself: see database.ts. */
  shared?: { role: Role; database: string } | undefined;
}
/** The two files an owner fills in. */
export function settingsFor({ jellyfin, ai, port, apiKey, username, copyEveryHours, shared }: Settings): { settings: string; secrets: string } {
  return {
    settings: [
      `JELLYMIND_JELLYFIN_URL=${onlyLoopback(jellyfin)}`, ...(ai === undefined ? [] : [`JELLYMIND_AI_BASE_URL=${onlyLoopback(ai)}`, 'JELLYMIND_LLM_MODEL=large']),
      'JELLYMIND_SERVER_HOST=127.0.0.1', `JELLYMIND_SERVER_PORT=${port}`, `JELLYMIND_COPY_EVERY_HOURS=${copyEveryHours}`, 'JELLYMIND_COPIES_KEPT=2',
      ...(shared ? [`JELLYMIND_SERVER_ROLE=${shared.role}`] : []), '',
    ].join('\n'),
    secrets: [`JELLYMIND_JELLYFIN_API_KEY=${apiKey}`, `JELLYMIND_JELLYFIN_USERNAME=${username}`, ...(shared ? [`JELLYMIND_DATABASE_URL=${shared.database}`] : []), ''].join('\n'),
  };
}
