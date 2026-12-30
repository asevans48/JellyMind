import { differs, refine, type Card, type Found, type Hit, type PlanAnswer, type Reading } from '@jellymind/app-logic';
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
  /** Something to start, once the viewer presses Enter. */
  start?: { card: Card; certain: boolean } | { list: string; title: string };
}

/** The part of an index a prompt needs, wherever that is. */
export interface Mind {
  readonly thinks: boolean;
  read(text: string, lists: string[]): Promise<Reading>;
  plan(text: string, lists: string[]): Promise<QueryPlan | undefined>;
  find(plan: QueryPlan, options: { only?: string[] | undefined; not?: string[] | undefined }): Promise<PlanAnswer>;
}
/** Below this, a name was more of a guess. */
const CERTAIN = 0.8;

/** Adds what only this device knows: watched, saved and the viewer's lists. */
async function carryOut(mind: Mind, library: LibraryService, plan: QueryPlan, sure: boolean, within?: readonly string[]): Promise<Answer> {
  const { unwatchedOnly, savedOnly, list: listName } = plan.filters;
  const titles = library.titles();
  const list = library.lists.find((l) => l.title === listName);
  const saved = savedOnly ? titles.filter((c) => c.favourite).map((c) => c.id) : undefined;
  const limits = [saved, list?.items, within].filter((x) => x !== undefined);
  const only = limits.length ? limits.reduce((a, b) => a.filter((id) => b.includes(id))) as string[] : undefined;
  const found = await mind.find(plan, { only, not: unwatchedOnly ? titles.filter((c) => c.played).map((c) => c.id) : undefined });
  const cards = await library.cards([...found.titles.map((f) => f.id), ...found.episodes.map((f) => f.id), ...(found.reference ? [found.reference.id] : [])]);
  const matches = (all: Found[]): Match[] => all.flatMap((f) => {
    const card = cards.get(f.id);
    return card ? [{ card, ...(f.person ? { why: `With ${f.person}` } : {}) }] : [];
  });
  const target = found.reference && cards.get(found.reference.id);
  const acts = plan.intent === 'play' || plan.intent === 'resume' || plan.intent === 'continue_series';
  const start = !acts ? undefined : target ? { card: target, certain: (found.reference?.score ?? 0) >= CERTAIN } : list ? { list: list.id, title: list.title } : undefined;
  const alike = matches(found.titles);
  return {
    // What is about to start comes first.
    titles: acts && target ? [{ card: target }] : alike,
    episodes: matches(found.episodes), meaning: found.meaning, sure, ...(start ? { start } : {}),
    // The name as the library spells it.
    plan: target ? { ...plan, referenceTitle: target.title } : plan,
  };
}

const names = (library: LibraryService) => library.lists.map((l) => l.title);

export async function ask(mind: Mind, library: LibraryService, text: string, { before, plan, within }: { before?: QueryPlan | undefined; plan?: QueryPlan | undefined; /** Only these titles. */ within?: readonly string[] | undefined } = {}): Promise<Answer> {
  if (plan) return carryOut(mind, library, plan, true, within);
  const read = await mind.read(text, names(library));
  return carryOut(mind, library, before ? refine(before, read.plan) : read.plan, read.sure || !mind.thinks, within);
}

export async function think(mind: Mind, library: LibraryService, text: string, before?: QueryPlan, within?: readonly string[]): Promise<Answer | undefined> {
  const lists = names(library);
  const read = await mind.read(text, lists);
  if (read.sure || !mind.thinks) return undefined;
  const plan = await mind.plan(text, lists);
  // A different wording of the same thing would only shuffle what the viewer is looking at.
  if (!plan || !differs(plan, read.plan)) return undefined;
  return carryOut(mind, library, before ? refine(before, plan) : plan, true, within);
}

/** Titles for a description or a name, without the language model and without what depends on the viewer. */
export async function titlesFor(mind: Mind, text: string): Promise<{ hits: Hit[]; genres: string[] }> {
  const { plan } = await mind.read(text, []);
  const { titles, reference } = await mind.find(plan, {});
  const rest = reference && plan.intent !== 'similar_to' ? [] : titles;
  return { hits: [...(reference ? [{ id: reference.id, score: rest[0]?.score ?? 1 }] : []), ...rest.map(({ id, score }) => ({ id, score }))], genres: plan.filters.genres };
}
