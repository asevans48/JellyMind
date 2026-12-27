import type { Card } from './types.ts';

export function runtime(seconds: number | undefined): string {
  if (!seconds) return '';
  const minutes = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(minutes / 60);
  return h ? `${h}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes} min`;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const tail = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`;
}

export function ago(iso: string | undefined, now: number): string {
  if (!iso) return '';
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000);
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

export const episodeCode = (c: Card): string =>
  c.season === undefined || c.episode === undefined ? '' : `S${c.season} E${c.episode}`;
export const left = (c: Card): number => Math.max(0, (c.duration ?? 0) - c.position);
export const progress = (c: Card): number => (c.duration && c.position ? Math.min(1, c.position / c.duration) : 0);
export const facts = (...parts: (string | number | undefined | false)[]): string => parts.filter(Boolean).join(' · ');
