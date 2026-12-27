/** Watched state kept on this device while the server is read-only. */
export interface OverlayEntry {
  position?: number;
  played?: boolean;
  favourite?: boolean;
  hidden?: boolean;
  at: string;
  /** Set for episodes, so the series can be found again. */
  seriesId?: string;
}
export interface WatchState {
  position: number;
  played: boolean;
  favourite: boolean;
  lastPlayed?: string;
}

export function withOverlay(server: WatchState, local: OverlayEntry | undefined): WatchState {
  if (!local) return server;
  const watched = local.position !== undefined || local.played !== undefined;
  // As on the server, a title marked as not watched has no date either.
  const cleared = local.played === false && !local.position;
  return {
    position: local.position ?? (local.played === undefined ? server.position : 0),
    played: local.played ?? server.played,
    favourite: local.favourite ?? server.favourite,
    ...(cleared ? {} : watched ? { lastPlayed: local.at } : server.lastPlayed ? { lastPlayed: server.lastPlayed } : {}),
  };
}

/** Jellyfin's default resume rules: under 5% is not started, over 90% is finished. */
export function settle(position: number, duration: number): { position: number; played?: boolean } {
  const share = duration > 0 ? position / duration : 0;
  if (share > 0.9) return { position: 0, played: true };
  if (share < 0.05 || duration < 300) return { position: 0 };
  return { position };
}
