import { complete, differs, refine, type Card, type Found, type Hit, type PlanAnswer, type Reading } from '@jellymind/app-logic';
import type { QueryPlan } from '@jellymind/contracts';
import type { LibraryService } from './library.ts';

export interface Match { card: Card; why?: string }
export interface SearchResult {
  titles: Match[];
  episodes: Match[];
  /** False when only words were matched, because no embeddings model is ready. */
  meaning: boolean;
}
/** What came of a prompt. */
export interface Answer extends SearchResult {
  plan: QueryPlan;
  /** Nothing is left for the language model to work out, or there is none. */
  sure: boolean;
  /** What was to be avoided and could not be, for want of an embeddings model or a newer server. The plan has it no more. */
  unmet?: string[];
  /** Something to start, once the viewer presses Enter. */
  start?: { card: Card; certain: boolean } | { list: string; title: string };
}

/** What the viewer's own marks make of a plan, as ids. */
export interface Limits { only?: string[] | undefined; not?: string[] | undefined; also?: string[] | undefined }
/** The part of an index a prompt needs, wherever that is. */
export interface Mind {
  readonly thinks: boolean;
  read(text: string, lists: string[]): Promise<Reading>;
  plan(text: string, lists: string[]): Promise<QueryPlan | undefined>;
  /** `also` are titles that fit the genres of the plan, though the index does not know it. */
  find(plan: QueryPlan, options: Limits): Promise<PlanAnswer>;
}
/** Below this, a name was more of a guess. */
const CERTAIN = 0.8;

/** The index is the same for every viewer, so it is told which titles this one put under these genres, or took off them. */
function byHand(titles: readonly Card[], { genres, notGenres }: Pick<QueryPlan['filters'], 'genres' | 'notGenres'>): Pick<Limits, 'not' | 'also'> {
  const [asked, out] = [genres, notGenres].map((all) => new Set(all.map((g) => g.toLowerCase()))) as [Set<string>, Set<string>];
  const changed = titles.filter((c) => c.byHand && [...c.byHand.added, ...c.byHand.removed].some((g) => asked.has(g.toLowerCase()) || out.has(g.toLowerCase())));
  const has = (c: Card) => [...asked].every((g) => c.genres.some((x) => x.toLowerCase() === g)) && !c.genres.some((x) => out.has(x.toLowerCase()));
  return changed.length ? { also: changed.filter(has).map((c) => c.id), not: changed.filter((c) => !has(c)).map((c) => c.id) } : {};
}

/** Adds what only this device knows: watched, saved and the viewer's lists. */
async function carryOut(mind: Mind, library: LibraryService, plan: QueryPlan, sure: boolean, within?: readonly string[]): Promise<Answer> {
  const { unwatchedOnly, savedOnly, list: listName } = plan.filters;
  const titles = library.titles();
  const list = library.lists.find((l) => l.title === listName);
  const saved = savedOnly ? titles.filter((c) => c.favourite).map((c) => c.id) : undefined;
  const limits = [saved, list?.items, within].filter((x) => x !== undefined);
  const only = limits.length ? limits.reduce((a, b) => a.filter((id) => b.includes(id))) as string[] : undefined;
  const own = byHand(titles, plan.filters);
  const not = [...(own.not ?? []), ...(unwatchedOnly ? titles.filter((c) => c.played).map((c) => c.id) : [])];
  const found = await mind.find(plan, { only, not: not.length ? not : undefined, ...(own.also?.length ? { also: own.also } : {}) });
  const cards = await library.cards([...found.titles.map((f) => f.id), ...found.episodes.map((f) => f.id), ...(found.reference ? [found.reference.id] : [])]);
  const matches = (all: Found[]): Match[] => all.flatMap((f) => {
    const card = cards.get(f.id);
    return card ? [{ card, ...(f.person ? { why: `With ${f.person}` } : {}) }] : [];
  });
  const target = found.reference && cards.get(found.reference.id);
  const acts = plan.intent === 'play' || plan.intent === 'resume' || plan.intent === 'continue_series';
  const start = !acts ? undefined : target ? { card: target, certain: (found.reference?.score ?? 0) >= CERTAIN } : list ? { list: list.id, title: list.title } : undefined;
  const alike = matches(found.titles);
  // Nothing is shown as left out that was not.
  const { genres = false, people = false, meaning = false } = found.leftOut ?? {};
  const { notGenres, notPeople } = plan.filters;
  const unmet = [...(genres ? [] : notGenres), ...(people ? [] : notPeople), ...(meaning ? [] : plan.avoid)];
  const kept = { ...plan, avoid: meaning ? plan.avoid : [], filters: { ...plan.filters, notGenres: genres ? notGenres : [], notPeople: people ? notPeople : [] } };
  return {
    // What is about to start comes first.
    titles: acts && target ? [{ card: target }] : alike,
    episodes: matches(found.episodes), meaning: found.meaning, sure, ...(unmet.length ? { unmet } : {}), ...(start ? { start } : {}),
    // The name as the library spells it.
    plan: target ? { ...kept, referenceTitle: target.title } : kept,
  };
}

const names = (library: LibraryService) => library.lists.map((l) => l.title);

export async function ask(mind: Mind, library: LibraryService, text: string, { before, plan, within }: { before?: QueryPlan | undefined; plan?: QueryPlan | undefined; /** Only these titles. */ within?: readonly string[] | undefined } = {}): Promise<Answer> {
  if (plan) return carryOut(mind, library, complete(plan), true, within);
  const read = await mind.read(text, names(library));
  return carryOut(mind, library, before ? refine(complete(before), read.plan) : read.plan, read.sure || !mind.thinks, within);
}

export async function think(mind: Mind, library: LibraryService, text: string, before?: QueryPlan, within?: readonly string[]): Promise<Answer | undefined> {
  const lists = names(library);
  const read = await mind.read(text, lists);
  if (read.sure || !mind.thinks) return undefined;
  const plan = await mind.plan(text, lists);
  // A different wording of the same thing would only shuffle what the viewer is looking at.
  if (!plan || !differs(plan, read.plan)) return undefined;
  return carryOut(mind, library, before ? refine(complete(before), plan) : plan, true, within);
}

/** Titles for a description or a name, without the language model. Of what depends on the viewer only the genres count, of `titles` when they are given. */
export async function titlesFor(mind: Mind, text: string, titles: readonly Card[] = []): Promise<{ hits: Hit[]; genres: string[]; spared: boolean }> {
  const { plan } = await mind.read(text, []);
  const { titles: found, reference, leftOut } = await mind.find(plan, byHand(titles, plan.filters));
  const rest = reference && plan.intent !== 'similar_to' ? [] : found;
  return { hits: [...(reference ? [{ id: reference.id, score: rest[0]?.score ?? 1 }] : []), ...rest.map(({ id, score }) => ({ id, score }))], genres: plan.filters.genres, spared: leftOut?.meaning ?? false };
}
