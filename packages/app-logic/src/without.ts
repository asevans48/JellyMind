import { GENRE_WORDS } from './genres.ts';
import { MOOD_WORDS, moodOf } from './moods.ts';

/** What a request asks to be spared. */
export interface Without {
  /** The request with all of it taken out, in lower case. */
  rest: string;
  notGenres: string[];
  /** As the library spells them. */
  notPeople: string[];
  avoid: string[];
  /** "no shows" leaves movies. */
  type?: 'Movie' | 'Series';
  /** "not too long" is a length and nothing to avoid. */
  short?: true;
  /** Only known words were met. */
  sure: boolean;
}

const LEADS = 'anything but|everything but|all but|anything except(?: for)?|everything except(?: for)?|except(?: for)?|excluding|other than|without|with no|' +
  "(?:do not|don't) (?:want|show me|give me|like)|(?:isn't|aren't|not) (?:too|so|as|very|that|overly)|isn't|aren't|nothing too|nothing(?! but )|not|no more|no|minus|less|avoid";
/** These ask for less of something, and not for none of it. */
const SOFT = /(?: (?:too|so|as|very|that|overly)|^less)$/;
/** Hardly ever part of a plot when a known word closes the sentence. Speech comes without commas: "one before bed nothing scary". */
const PLAIN = /^(?:nothing(?: too)?|not (?:too|overly)|(?:anything|everything|all) but|(?:anything |everything )?except(?: for)?|excluding)$/;
const THINGS = 'movies?|films?|shows?|series|stories|stuff|things?|ones?|titles?';
/** Before "not" or "without", these end what is asked for. "A world without war" is a plot. */
const ENDS = new RegExp(`(?:^|,|\\b(?:but|and|though|just|please|something|anything|story|comedy|drama|thriller|mystery|${THINGS}))$`);
/** What may follow "no" and is not something to avoid: lengths, ages, what was watched, and the player's own words. */
const OTHER = /\b(?:\d+|long|longer|short|shorter|old|older|new|newer|recent|seen|watched|watch|see|more|less|than|matter|idea|one|sure|subtitles?|sound|ads?|i|we|my|it|that|this|from|in)\b/;
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What may stand between "nothing" and a name. */
const LINK = new RegExp(`^(?: (?:any|anything|a|an|the|${THINGS}))*(?: (?:with|starring|featuring|by|from|directed by|made by))?(?= )`);

/** `understood` tells whether nothing of a text is left over once it is read. */
export function readWithout(text: string, genres: readonly string[], people: ReadonlyMap<string, string>, understood: (before: string) => boolean): Without | undefined {
  const names = new Map<string, string>();
  for (const g of genres) for (const w of [plain(g), `${plain(g)}s`, ...(GENRE_WORDS[g] ?? [])]) names.set(w, g);
  const known = [...names.keys(), ...MOOD_WORDS].toSorted((a, b) => b.length - a.length).map(quote).join('|');
  // A mood first: "scary movies" are both one and a genre.
  const named = `(?:(?:any|anything|something|too|very|really|overly|so|a|an|the|that is|that's|with|about|to see|to watch) )*(${MOOD_WORDS.map(quote).join('|')}|${known})(?: (?:${THINGS}))?`;
  const item = `${named}(?= )`;
  const out: Without = { rest: '', notGenres: [], notPeople: [], avoid: [], sure: true };
  let rest = ` ${text.toLowerCase().replace(/’/g, "'").replace(/["“”]/g, ' ').replace(/\bsci-fi\b/g, 'sci fi').replace(/[,;:]/g, ' , ').replace(/\s+/g, ' ')} `;
  let found = false;
  const cut = (from: number, to: number) => {
    const before = rest.slice(0, from).replace(/(?: (?:,|but|and|or|though|just|please|i|that|that is|that's|which is))+$/, '');
    rest = `${before} , ${rest.slice(to).replace(/^ (?:please|at all)(?= )/, '').trim()} `.replace(/^ ,/, '').replace(/[ ,]+$/, ' ').replace(/^ ?/, ' ');
    found = true;
  };
  /** Somebody of the library by their full name: "with Mara Voss in it", "Mara Voss films". Answers how long that is. */
  const personIn = (tail: string): number | undefined => {
    const from = (LINK.exec(tail)?.[0] ?? '').length;
    const words = tail.slice(from + 1).split(' ');
    for (let size = Math.min(4, words.length); size > 1; size--) {
      const name = words.slice(0, size).join(' ');
      const person = people.get(name) ?? people.get(name.replace(/'s$/, ''));
      if (!person) continue;
      out.notPeople.push(person);
      const to = from + 1 + name.length;
      return to + (new RegExp(`^ (?:${THINGS}|in (?:it|them))(?= )`).exec(tail.slice(to))?.[0].length ?? 0);
    }
    return undefined;
  };
  const note = (word: string, soft: boolean) => {
    const mood = moodOf(word);
    const genre = mood ? genres.find((g) => g === mood.genre) : names.get(word);
    if (mood) out.avoid.push(word);
    if (genre && !(mood && soft)) out.notGenres.push(genre);
  };

  const long = / (?:(?:,|but|and) )*(?:not|nothing)(?: too| very| that| so)? long(?= )/.exec(rest);
  if (long) {
    out.short = true;
    cut(long.index, long.index + long[0].length);
  }
  let at = 0;
  for (;;) {
    const lead = new RegExp(` (${LEADS})(?= )`, 'g');
    lead.lastIndex = at;
    const m = lead.exec(rest);
    if (!m) break;
    // Overlapping the last blank, so that the next search finds one that follows at once.
    at = m.index + 1;
    const said = m[1] as string;
    const before = rest.slice(0, m.index).trim().replace(/ (?:that|which|that's|(?:that|which) (?:is|are))$/, '');
    const from = m.index + m[0].length;
    const after = rest.slice(from);
    const closes = PLAIN.test(said) && new RegExp(`^ ${item} (?:$|,|please|(?:or|nor) ${named} (?:$|,))`).test(after);
    // A full name behind "no" or "without" is no plot, whatever stands before it.
    const person = SOFT.test(said) ? undefined : personIn(after);
    if (person === undefined && !closes && !ENDS.test(before) && !understood(before)) continue;

    const kind = new RegExp(`^ (?:any )?(movies?|films?|shows?|tv shows?|series)(?= (?:$|,|and|or|but))`).exec(after);
    if (kind && !SOFT.test(said)) {
      out.type = /^(?:movie|film)/.test(kind[1] as string) ? 'Series' : 'Movie';
      cut(m.index, from + kind[0].length);
      at = 0;
      continue;
    }
    const first = person === undefined ? new RegExp(`^ ${item}`).exec(after) : undefined;
    if (first || person !== undefined) {
      const soft = SOFT.test(said);
      let to = person ?? (first as RegExpExecArray)[0].length;
      if (first) note(first[1] as string, soft);
      for (;;) {
        const or = soft ? undefined : /^ (?:, )?(?:or|nor|and)(?: (?:no|not|nothing))?(?= )/.exec(after.slice(to));
        // "No westerns and with Mara Voss" wants her.
        const also = or && !(or[0].endsWith('and') && /^ (?:with|starring|by|from) /.test(after.slice(to + or[0].length))) ? personIn(after.slice(to + or[0].length)) : undefined;
        if (or && also !== undefined) {
          to += or[0].length + also;
          continue;
        }
        const next = new RegExp(`^ (,|(?:, )?(?:or|nor|and)(?: (?:no|not|anything|nothing)(?! (?:too|so|as|very|that|overly) ))?) ${item}`).exec(after.slice(to));
        if (!next) break;
        const [joined, word] = [next[1] as string, next[2] as string];
        // "No horror, comedies" wants comedies. "No horror, westerns or musicals" goes on to an "or".
        if (joined === ',' && !new RegExp(`^(?: , ${item})+ (?:, )?(?:or|nor) ${item}`).test(after.slice(to))) break;
        if (/^(?:, )?and$/.test(joined) && moodOf(word)?.liked && /^(?:not|less)/.test(said)) break;
        note(word, soft);
        to += next[0].length;
      }
      cut(m.index, from + to);
      at = 0;
      continue;
    }
    // A word the library does not know: "a heist, no clowns". Only where it cannot be the start of a name or a plot.
    const theme = /^ ((?:[^ ,]+ ){0,2}[^ ,]+)(?= (?:,|but |$))/.exec(after);
    const about = /^(?:with|about|involving) /.exec(theme?.[1] ?? '');
    if (!theme || SOFT.test(said) || !(about && said === 'nothing') && !(/(?:,|\bbut)$/.test(before) && /^(?:no|without|nothing|except|except for|excluding)$/.test(said))) continue;
    const words = (theme[1] as string).replace(/^(?:with|about|involving) /, '').replace(/^(?:any|a|an|the) /, '').replace(new RegExp(` (?:${THINGS})$`), '');
    if (!words || OTHER.test(words) || people.has(words)) continue;
    out.avoid.push(words);
    out.sure = false;
    cut(m.index, from + theme[0].length);
    at = 0;
  }
  if (!found) return undefined;
  return { ...out, rest: rest.trim(), notGenres: [...new Set(out.notGenres)], notPeople: [...new Set(out.notPeople)], avoid: [...new Set(out.avoid)] };
}
/** Words of `said`, that were put in lower case, as they were typed. */
export function asSaid(rest: string, said: string): string {
  const typed = new Map(said.split(/[\s,;:"“”]+/).map((w) => [w.toLowerCase(), w]));
  return rest.split(' ').map((w) => typed.get(w) ?? w).join(' ').replace(/ ,/g, ',').replace(/^[ ,]+|[ ,]+$/g, '');
}
