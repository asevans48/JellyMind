import type { Vocabulary } from './prompt.ts';
import { plain } from './text.ts';

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen'];
const ROMAN: Record<string, string> = { ii: 'two', iii: 'three', iv: 'four', vi: 'six', vii: 'seven', viii: 'eight', ix: 'nine', xi: 'eleven', xii: 'twelve' };
const spoken = (s: string) => plain(s.replace(/_/g, ' ')).split(' ').map((w) => DIGITS[Number(w)] ?? ROMAN[w] ?? w).join(' ');

/** Letters that sound alike become one letter, and every run of vowels one "a". Spaces go, since words are often split wrongly. */
function sound(s: string): string {
  return spoken(s)
    .replace(/\b(?:kn|gn)/g, 'n').replace(/\bwr/g, 'r').replace(/\bwh/g, 'w').replace(/mb\b/g, 'm').replace(/ /g, '')
    .replace(/tch|ch|sh|sch|ti(?=on)|ci(?=a)/g, 'X').replace(/dg|j/g, 'J').replace(/ph/g, 'f').replace(/th/g, 'T').replace(/gh/g, '')
    .replace(/c(?=[eiy])/g, 's').replace(/ck|[cq]/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's').replace(/[aeiouyhw]+/g, 'a').replace(/(.)\1+/g, '$1');
}
const NEAR = ['pb', 'td', 'kg', 'fv', 'sX', 'XJ', 'mn', 'tT', 'dT', 'sT', 'fT', 'lr', 'pf', 'bv', 'kX', 'tX', 'dJ'];
const near = new Set(NEAR.flatMap((p) => [p, `${p[1]}${p[0]}`]));
const weight = (c: string) => (c === 'a' ? 0.35 : 1);
const swap = (a: string, b: string) => (a === b ? 0 : near.has(a + b) ? 0.4 : a === 'a' || b === 'a' ? 1.1 : 1);
/** 1 when two texts sound the same, 0 when nothing in them does. */
function alike(a: string, b: string): number {
  const size = (s: string) => [...s].reduce((n, c) => n + weight(c), 0);
  const most = Math.max(size(a), size(b));
  if (Math.abs(size(a) - size(b)) > most * 0.4) return 0;
  let row = [0];
  for (const c of b) row.push((row.at(-1) ?? 0) + weight(c));
  for (const x of a) {
    const next = [(row[0] ?? 0) + weight(x)];
    for (let j = 1; j <= b.length; j++) {
      const y = b[j - 1] as string;
      next.push(Math.min((row[j] ?? 0) + weight(x), (next[j - 1] ?? 0) + weight(y), (row[j - 1] ?? 0) + swap(x, y)));
    }
    row = next;
  }
  return 1 - (row.at(-1) ?? 0) / most;
}

/** The speech model sometimes says everything again, and may stop half way through a word. */
function once(text: string): string {
  const words = text.split(/\s+/);
  const bare = words.map(plain);
  for (let half = 2; half < words.length; half++) {
    const rest = bare.slice(half);
    if (rest.length >= 2 && rest.every((w, i) => w === bare[i % half] || (i === rest.length - 1 && bare[i % half]?.startsWith(w)))) return words.slice(0, half).join(' ');
  }
  return text;
}

/** How requests that name something begin, and what those words are often heard as. */
const OPENERS: { say: string; heard: RegExp }[] = [
  { say: 'play', heard: /^(?:play\w*|place|please|pleas|plate|plays|clay|slay|lay|pray|clean|played|blay)\b/ },
  { say: 'something like', heard: /^some ?things? (?:like|likes|light|lake)\b/ },
  { say: 'movies like', heard: /^(?:movies?|films?) (?:like|likes|light)\b/ },
];
/** What follows "with" is no name when it starts like this. */
const NO_NAME = /^(?:an?|the|some|lots?|no|many|good|great|short|that|this|my|your|people|only)\b/;
const WITH = /^(.*?\b(?:movies?|mervies|films?|shows?|series|something|anything|comedies|dramas|thrillers)) (?:with|would|width|starring|featuring|by) (.+)$/;
const TITLE = 0.72;
/** Without a beginning that is known, the whole of it has to sound right. */
const WHOLE = 0.8;
const PERSON = 0.68;

/**
 * Puts right what a speech model misheard, using the names in the library. Only a request that names
 * something is touched, and only when a name in the library sounds clearly like what was heard.
 */
export function correct(heard: string, vocabulary: Pick<Vocabulary, 'people' | 'titles'>): string {
  const text = once(heard.trim()).replace(/[.,!?]+$/, '');
  const low = plain(text);
  if (!low) return '';
  const exact = (name: string) => (vocabulary.titles.find(name, { limit: 1 })[0]?.score ?? 0) === 1;

  const best = <T>(all: Iterable<T>, wanted: string, of: (x: T) => string): { x: T; score: number } | undefined => {
    let top: { x: T; score: number } | undefined;
    for (const x of all) {
      const score = alike(wanted, of(x));
      if (score > (top?.score ?? 0)) top = { x, score };
    }
    return top;
  };

  for (const { say, heard: opener } of OPENERS) {
    const m = opener.exec(low);
    if (!m) continue;
    if (/^(?:that|this|the) (?:one|movie|film|show)\b|^(?:something|anything)\b/.test(low.slice(m[0].length).trim())) return text;
    const rest = low.slice(m[0].length).trim();
    if (rest && exact(rest)) return `${say} ${rest}`;
    // The opener is compared as well, because its end and the start of the name run together.
    const whole = sound(low);
    const found = best(vocabulary.titles.names, whole, (t) => sound(`${say} ${t}`));
    const alone = found && alike(sound(rest || low), sound(found.x));
    if (found && found.score >= TITLE && (alone ?? 0) >= TITLE - 0.2) return `${say} ${found.x}`;
  }

  // The first word can be anything: "Clear" and "Click" have both been "Play".
  if (!exact(low)) {
    const found = best(vocabulary.titles.names, sound(low), (t) => sound(`play ${t}`));
    if (found && found.score >= WHOLE) return `play ${found.x}`;
  }

  const people = WITH.exec(low);
  if (people && !NO_NAME.test(people[2] as string) && !vocabulary.people.has(people[2] as string)) {
    const found = best(vocabulary.people.values(), sound(people[2] as string), sound);
    if (found && found.score >= PERSON) return `${(people[1] as string).replace('mervies', 'movies')} with ${found.x}`;
  }

  // "Unwatched" loses its first sound more often than not.
  return text.replace(/^(?:and|i'm|on|un) ?watch(?:ed)?\b/i, 'unwatched');
}
