/** Which channel a name means. No imports that need more, so the window can use it too. */
import type { Choice } from './types.ts';

/** Lower case, no accents or punctuation. */
export const plain = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const TV = '(?:(?:tv|television) )?(?:channels?|stations?)';
/** The name alone: "my Comedy channel" and "the channel called Comedy" are both "comedy". */
export const bareName = (name: string): string =>
  plain(name).replace(/^(?:(?:all|every|of|the|my|our|that|this) )+(?=.)/, '').replace(new RegExp(`^${TV} (?:(?:called|named|titled) )?(?=.)`), '').replace(new RegExp(`(?<=.) ${TV}$`), '');
/** "The channel", without saying which. */
export const nameless = (name: string): boolean => new RegExp(`^(?:${TV}|one)$`).test(bareName(name));

/** One form for "comedy" and "comedies". */
export const stem = (w: string) => w.replace(/(?:ies|ie)$/, 'y').replace(/(?<=\w{3})s$/, '');
export const sameName = (a: string, b: string): boolean => bareName(a) === bareName(b);
/** Every word of the name is in the title. */
export function partOf(name: string, title: string): boolean {
  const has = new Set(plain(title).split(' ').map(stem));
  const words = bareName(name).split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => has.has(stem(w)));
}

/** Titles that the words of a request fit as well as this one. None when they do not name it at all. */
export function asLikely<T extends { title: string }>(request: string, one: T, all: readonly T[]): T[] {
  const said = new Set(plain(request).split(' ').map(stem));
  const heard = (c: T) => bareName(c.title).split(' ').filter((w) => w.length > 2 && !/^(?:the|and|for|with)$/.test(w)).map(stem).filter((w) => said.has(w));
  const words = heard(one);
  return words.length ? all.filter((c) => c !== one && words.every((w) => heard(c).includes(w))) : [];
}

/** The one that an answer to "which one" picks, if it picks one. */
export function pick(answer: string, among: readonly Choice[]): Choice | undefined {
  const one = (some: readonly Choice[]) => (some.length === 1 ? some[0] : undefined);
  const said = plain(answer).replace(/^(?:i mean|i meant|it is|its) /, '').replace(/ please$/, '');
  const exact = one(among.filter((c) => plain(c.title) === said));
  if (exact) return exact;
  const kinds = [/\b(?:channel|station)\b/.test(said) && 'channel', /\bplay ?list\b/.test(said) && 'playlist', /\bcollection\b/.test(said) && 'collection'].filter(Boolean);
  const pool = kinds.length === 1 ? among.filter((c) => c.kind === kinds[0]) : among;
  const name = bareName(said.replace(/^the /, '').replace(/(?:^| )(?:play ?list|collection|one)$/, ''));
  if (!name || nameless(name)) return one(pool);
  if (/^(?:shared|for everyone)$/.test(name)) return one(pool.filter((c) => c.shared));
  if (/^(?:mine|own)$/.test(name)) return one(pool.filter((c) => !c.shared));
  if (/^(?:first|second|third)$/.test(name)) return among[['first', 'second', 'third'].indexOf(name)];
  return one(pool.filter((c) => sameName(name, c.title))) ?? one(pool.filter((c) => partOf(name, c.title)));
}
