/** Which titles of a channel the words of the viewer mean. */
import { plain, stem } from './channel-names.ts';
import type { OnChannel } from './types.ts';

/** "The show Town Hall" and "Low Tide (2020)" without what is no part of the name. */
const bare = (name: string) => name.replace(/^["“”']+|["“”']+$/g, '').replace(/\s*(?:\(\d{4}\)|\bfrom \d{4})$/i, '')
  .replace(/^(?:the\s+)?(?:tv\s+)?(?:shows?|series|movies?|films?)\s+(?=\S)/i, '').replace(/(?<=\S)\s+(?:movies?|films?|shows?|series)$/i, '').replace(/^["“”']+|["“”']+$/g, '');
const key = (s: string) => plain(s).replace(/^(?:the|a|an) (?=.)/, '');
const wordsOf = (s: string) => key(s).split(' ').filter(Boolean).map(stem);

function exact(name: string, among: readonly OnChannel[]): OnChannel[] {
  const forms = new Set([key(name), key(bare(name))].filter(Boolean));
  const fits = among.filter((t) => forms.has(key(t.title)));
  // Of "It" and "It (2017)" a year tells them apart.
  const year = Number(/\b(\d{4})\)?["”]?$/.exec(name)?.[1]);
  const then = fits.filter((t) => t.year === year);
  return then.length ? then : fits;
}
/** All words of the name are in the title. One little word says nothing. */
function part(name: string, among: readonly OnChannel[]): OnChannel[] {
  const words = wordsOf(bare(name));
  if (!words.some((w) => w.length > 2 && !/^(?:the|and|for|all|with)$/.test(w))) return [];
  return among.filter((t) => {
    const has = new Set(wordsOf(t.title));
    return words.every((w) => has.has(w));
  });
}
/** The titles that a name fits: those called that, or else those with all its words. */
export function fitting(name: string, among: readonly OnChannel[]): OnChannel[] {
  const same = exact(name, among);
  return same.length ? same : part(name, among);
}

/** Names joined to one, as in "Salt, Pepper and Rust", have no more parts than this. */
const JOINED = 6;
/** The names in "A, B and C". A name may have "and" or a comma in it, so the longest stretch that fits a title wins. */
export function namesIn(words: string, among: readonly OnChannel[]): string[] {
  // Every other one is what stands between two names.
  const parts = words.split(/(\s*(?:,\s*(?:and\s+)?|\s(?:and|or)\s+|;|&)\s*)/i);
  const said = (from: number, to: number) => parts.slice(from, to).join('').trim();
  type Piece = string | [from: number, to: number];
  const pass = (from: number, to: number, fits: typeof exact): Piece[] => {
    for (let size = Math.min(to - from, 2 * JOINED - 1); size > 0; size -= 2) {
      for (let at = from; at + size <= to; at += 2) {
        const name = said(at, at + size);
        if (!name || !fits(name, among).length) continue;
        return [...(at > from ? pass(from, at - 1, fits) : []), name, ...(at + size < to ? pass(at + size + 1, to, fits) : [])];
      }
    }
    return [[from, to]];
  };
  return pass(0, parts.length, exact).flatMap((x) => (typeof x === 'string' ? [x] : pass(...x, part)))
    .flatMap((x) => (typeof x === 'string' ? [x] : parts.slice(...x).filter((_, i) => i % 2 === 0).map((p) => p.trim()).filter(Boolean)));
}
