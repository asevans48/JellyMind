import { episodeCode, facts, left, runtime, ago, type Card } from '@jellymind/app-logic';
import type { Details } from '@jellymind/viewer';

export interface Season { number: number; name: string; episodes: Card[]; watched: number }
/** What a page about a show has to say about its episodes. */
export interface Show { seasons: Season[]; next: Card | undefined; /** Which season is shown first. */ at: number }

/** `continuing` is what Continue watching has for the show. */
export function showOf(episodes: readonly Card[], continuing?: Card): Show {
  const numbers = [...new Set(episodes.map((e) => e.season ?? 0))];
  const seasons = numbers.map((number): Season => {
    const mine = episodes.filter((e) => (e.season ?? 0) === number);
    return { number, name: number ? `Season ${number}` : 'Specials', episodes: mine, watched: mine.filter((e) => e.played).length };
  });
  const next = continuing ?? episodes.find((e) => !e.played) ?? episodes[0];
  return { seasons, next, at: Math.max(0, seasons.findIndex((s) => s.number === (next?.season ?? 0))) };
}

const stars = (c: Card) => (c.rating ? `★ ${c.rating.toFixed(1)}` : '');
/** The line under a title: year, length or seasons, who it is for, rating, picture. */
export function lineOf(card: Card, details?: Details): string {
  const seasons = new Set((details?.episodes ?? []).flatMap((e) => e.season || [])).size;
  return facts(
    card.year, card.type === 'Series' ? seasons > 0 && `${seasons} ${seasons === 1 ? 'season' : 'seasons'}` : runtime(card.duration), card.certificate, stars(card),
    details?.quality.split(' · ')[0],
  );
}
/** What the area above the rows of Home says about the card that has the focus. */
export function about(card: Card): { title: string; line: string } {
  if (card.type === 'Episode') {
    return { title: card.seriesTitle ?? card.title, line: facts(episodeCode(card), card.seriesTitle ? card.title : '', card.position ? `${runtime(left(card))} left` : runtime(card.duration)) };
  }
  return {
    title: card.title,
    line: facts(card.year, card.position ? `${runtime(left(card))} left` : runtime(card.duration), card.genres.slice(0, 2).join(', '), stars(card), card.type === 'Series' && card.unwatched ? `${card.unwatched} unwatched` : ''),
  };
}
/** Under a landscape card. */
export function caption(card: Card, now: number): string {
  if (card.type === 'Episode') return facts(episodeCode(card), card.position ? `${runtime(left(card))} left` : 'Next up');
  if (card.position) return facts(`${runtime(left(card))} left`, ago(card.lastPlayed, now));
  return facts(card.year, runtime(card.duration));
}
/** What the main button will do once there is a player. */
export function playLabel(card: Card, next?: Card): string {
  if (card.type !== 'Series') return card.position ? 'Resume' : 'Play';
  return next ? `${next.position ? 'Resume' : 'Play'} ${episodeCode(next)}`.trim() : 'Play';
}
/** Selecting an episode on Home opens its show, as there is no page for one episode. */
export const pageOf = (card: Card): string => (card.type === 'Episode' && card.seriesId ? card.seriesId : card.id);
