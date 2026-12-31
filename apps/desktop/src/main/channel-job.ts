import { Refusal, type ChannelPlan, type ChannelStep, type Entry } from '@jellymind/agents';
import { channelTitles, hasRules, KNOWN_GENRES, newSeed, readWish, type Card, type ChannelDraft, type ChannelRules } from '@jellymind/app-logic';
import type { ChannelService } from '@jellymind/viewer';

/** Near enough for a name with a slip in it: of any stretch, and of one name by itself, as for "play …". */
const SLIPS = [[0.75, 4], [0.55, 1]] as const;
const EXACT = 0.95;
/** Shown before the channel is made. */
const FIRST = 12;
/** Finds a title by its name, with a score of at least that. */
type ByName = (name: string, atLeast: number) => Card | undefined;

const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const entry = (c: Card): Entry => ({ id: c.id, title: c.title });

/**
 * The titles that "A, B and C" names. A name may have "and" or a comma in it, so the longest stretch that is a
 * title wins. `loose` forgives slips from the start; otherwise one name has to be exact before the rest may have them.
 */
export function namedIn(text: string, find: ByName, loose: boolean): { cards: Card[]; missing: string[]; guessed: string[] } {
  // Every other one is what stands between two names.
  const parts = text.split(/(\s*(?:,\s*(?:and\s+)?|\s(?:and|or)\s+|;|&)\s*)/i);
  const said = (from: number, to: number) => parts.slice(from, to).join('').trim().replace(/^["“”']+|["“”']+$/g, '').trim();
  const by = (name: string, atLeast: number) =>
    name ? (find(name, atLeast) ?? find(name.replace(/^(?:the\s+)?(?:tv\s+)?(?:shows?|series|movies?|films?)\s+(?=\S)/i, ''), atLeast)) : undefined;
  const guessed: string[] = [];
  type Piece = Card | [from: number, to: number];
  const pass = (from: number, to: number, atLeast: number, joined: number): Piece[] => {
    for (let size = Math.min(to - from, 2 * joined - 1); size > 0; size -= 2) {
      for (let at = from; at + size <= to; at += 2) {
        const card = by(said(at, at + size), atLeast);
        if (!card) continue;
        if (atLeast < EXACT) guessed.push(`Took “${said(at, at + size)}” to mean ${card.title}`);
        return [...(at > from ? pass(from, at - 1, atLeast, joined) : []), card, ...(at + size < to ? pass(at + size + 1, to, atLeast, joined) : [])];
      }
    }
    return [[from, to]];
  };
  const exact = pass(0, parts.length, EXACT, 4);
  // Names are joined to no more than four parts, or a long text would take long.
  const all = loose || exact.some((x) => !Array.isArray(x))
    ? SLIPS.reduce((found, [atLeast, joined]) => found.flatMap((x) => (Array.isArray(x) ? pass(...x, atLeast, joined) : [x])), exact) : exact;
  return {
    guessed,
    cards: [...new Map(all.flatMap((x) => (Array.isArray(x) ? [] : [[x.id, x] as const]))).values()],
    missing: all.flatMap((x) => (Array.isArray(x) ? parts.slice(...x).filter((_, i) => i % 2 === 0).map((p) => p.trim()).filter(Boolean) : [])),
  };
}

const list = (names: readonly string[]) => names.map((n) => `“${n}”`).join(', ').replace(/, ([^,]*)$/, ' and $1');
const nameOf = (seeds: readonly Card[], alike: boolean): string => {
  const [a, b, ...more] = seeds.map((c) => c.title);
  return !b ? `${alike ? 'More like ' : ''}${a}` : more.length ? `${a}, ${b} and more` : `${a} and ${b}`;
};

/** Works out the channel that a step asks for, from this library. Nothing is made. */
export async function workOut(step: ChannelStep, loose: boolean, { titles, channels, find }: { titles: readonly Card[]; channels: ChannelService; find: ByName }): Promise<{ plan: Omit<ChannelPlan, 'id'>; notes: string[] }> {
  const notes: string[] = [];
  const has = [...new Set(titles.flatMap((c) => c.genres))];
  let title = step.title?.trim();
  let unwatched = step.unwatched ?? false;
  let seeds: Card[] = [];
  let rules: ChannelRules = {};
  if (step.rules) {
    const { genres = [], ...rest } = step.rules;
    const same = (g: string) => has.find((x) => x.toLowerCase() === g.toLowerCase()) ?? KNOWN_GENRES.find((x) => x.toLowerCase() === g.toLowerCase());
    const known = genres.flatMap((g) => same(g) ?? []);
    const strange = genres.filter((g) => !same(g));
    if (strange.length) notes.push(`Your library has no genre ${list(strange)}`);
    // Without the only thing it was about, everything would be on it.
    if (strange.length && !known.length && !hasRules(rest)) throw new Refusal(`Your library has no genre ${list(strange)}`);
    rules = { ...rest, ...(known.length ? { genres: known } : {}) };
  }
  if (step.titles?.length) {
    const found = step.titles.map((name) => ({ name, card: find(name, EXACT) ?? find(name, 0.9) }));
    seeds = [...new Map(found.flatMap(({ card }) => (card ? [[card.id, card] as const] : []))).values()];
    const missing = found.filter((f) => !f.card).map((f) => f.name);
    if (missing.length && !seeds.length && !hasRules(rules) && !step.find) throw new Refusal(`Not in your library: ${list(missing.slice(0, 5))}`);
    if (missing.length) notes.push(`Not in your library, so left out: ${list(missing)}`);
    for (const { name, card } of found) if (card && !find(name, EXACT)) notes.push(`Took “${name}” to mean ${card.title}`);
  }
  const words = step.like ?? step.find;
  if (words && !seeds.length) {
    const { cards, missing, guessed } = namedIn(words, find, step.like !== undefined);
    seeds = cards;
    notes.push(...guessed);
    if (cards.length && missing.length) notes.push(`Not in your library, so left out: ${list(missing)}`);
    if (!cards.length) {
      const wish = readWish(words, has);
      const genres = [...new Set([...(rules.genres ?? []), ...(wish.rules.genres ?? [])])];
      rules = { ...rules, ...wish.rules, ...(genres.length ? { genres } : {}) };
      unwatched ||= wish.unwatched ?? false;
      if (wish.left) {
        if (step.like !== undefined) throw new Refusal(`Nothing in your library is called “${words}”. Use the name of a title you have, or say what kind, such as “make a 90s comedy channel”`);
        if (!loose) throw new Refusal(`Nothing in your library is called “${words}”`);
        const among = channelTitles(titles, { rules, unwatched });
        seeds = await channels.seedsFor(wish.left, among);
        if (!seeds.length) throw new Refusal(`Nothing in your library fits “${words}”. Name a few titles you have, or a kind, such as “make a 90s comedy channel”`);
        notes.push(hasRules(rules) ? `The channel starts from the titles of that kind that fit “${wish.left}” best, and fills itself with others like them`
          : `Nothing is called “${words}”, so the channel starts from what fits those words best`);
        title ??= capital(words).slice(0, 100);
        rules = {};
      } else {
        notes.push(...wish.notes);
        title ??= capital(words).slice(0, 100);
      }
    }
  }
  if (seeds.length && hasRules(rules)) {
    notes.push('A channel starts from titles or follows rules, not both, so this one starts from the titles');
    rules = {};
  }
  if (!seeds.length && !hasRules(rules) && !unwatched) throw new Refusal(`Say what ${title ? `“${title}”` : 'the channel'} should play: a few titles you have, or a kind, such as “90s comedies”`);
  const alike = seeds.length > 0 && step.alike !== false;
  title = (title || (seeds.length ? nameOf(seeds, alike) : (rules.genres?.join(rules.anyGenre ? ' or ' : ' ') || 'New channel'))).slice(0, 100);
  const taken = channels.names().find((n) => n.toLowerCase() === title.toLowerCase());
  if (taken) throw new Refusal(`There already is a channel called “${taken}”. Ask again with “called” and another name`);
  const plan: Omit<ChannelPlan, 'id' | 'total' | 'first'> = {
    title, seeds: seeds.map(entry), alike, ...(seeds.length ? {} : { rules }), ...(unwatched ? { unwatched } : {}),
  };
  const on = await channels.preview(draftOf(plan));
  if (!on.length) throw new Refusal(`Nothing in your library fits “${title}”`);
  return { plan: { ...plan, total: on.length, first: on.slice(0, FIRST).map(entry) }, notes };
}

/** As the editor would save it. */
export function draftOf({ title, seeds, alike, rules, unwatched, without }: Pick<ChannelPlan, 'title' | 'seeds' | 'alike' | 'rules' | 'unwatched' | 'without'>): ChannelDraft {
  const common = { title, seed: newSeed(), ...(unwatched ? { unwatched } : {}), ...(without?.length ? { without: without.map((e) => e.id) } : {}) };
  return seeds.length ? { ...common, items: seeds.map((s) => s.id), alike } : { ...common, rules: rules ?? {} };
}
