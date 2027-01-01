import type { QueryPlan } from '@jellymind/contracts';

/** What an index makes of a request, and what it finds for it. Here because an app that asks one elsewhere has none itself. */
export interface Reading {
  plan: QueryPlan;
  /** Nothing is left for a language model to work out. */
  sure: boolean;
}

/** Why a title was found, strongest first. */
export type Why = 'title' | 'person' | 'words' | 'meaning';
export interface Found { id: string; score: number; why: Why[]; person?: string }
export interface SearchAnswer {
  titles: Found[];
  episodes: Found[];
  /** False while no embedder has covered the library, or none answered. */
  meaning: boolean;
}

export interface PlanAnswer extends SearchAnswer {
  /** The title the plan names, and how sure the match is. */
  reference?: { id: string; score: number } | undefined;
  /** Which of the things to leave out were left out. Missing from a JellyMind server that knows nothing of them. */
  leftOut?: { genres: boolean; meaning: boolean; /** Missing from one that only knows of the others. */ people?: boolean } | undefined;
}

/** A plan that was stored, or comes from a JellyMind server, from before a plan could leave things out. */
export const complete = (p: QueryPlan): QueryPlan => ({
  ...p, avoid: (p.avoid as string[] | undefined) ?? [],
  filters: { ...p.filters, notGenres: (p.filters.notGenres as string[] | undefined) ?? [], notPeople: (p.filters.notPeople as string[] | undefined) ?? [] },
});

/** A follow-up such as "only the ones under two hours" adds to what was asked before. */
export function refine(before: QueryPlan, more: QueryPlan): QueryPlan {
  const [a, b] = [before.filters, more.filters];
  const both = (x: readonly string[], y: readonly string[], not: readonly string[] = []) => [...new Set([...x.filter((g) => !not.includes(g)), ...y])];
  return {
    ...before,
    intent: before.intent === 'similar_to' ? 'similar_to' : 'search',
    semanticQuery: [before.semanticQuery, more.semanticQuery].filter(Boolean).join(', ') || null,
    lexicalQuery: before.lexicalQuery ?? more.lexicalQuery,
    sort: more.sort === 'relevance' ? before.sort : more.sort,
    avoid: both(before.avoid, more.avoid),
    filters: {
      types: b.types.length ? b.types : a.types,
      // What was said last counts: "no horror" takes back horror, and the other way round.
      genres: both(a.genres, b.genres, b.notGenres), notGenres: both(a.notGenres, b.notGenres, b.genres), people: both(a.people, b.people, b.notPeople), notPeople: both(a.notPeople, b.notPeople, b.people),
      yearFrom: b.yearFrom ?? (b.yearTo ? null : a.yearFrom), yearTo: b.yearTo ?? (b.yearFrom ? null : a.yearTo),
      maxRuntimeMinutes: b.maxRuntimeMinutes ?? a.maxRuntimeMinutes, minRating: b.minRating ?? a.minRating,
      unwatchedOnly: a.unwatchedOnly || b.unwatchedOnly, savedOnly: a.savedOnly || b.savedOnly, list: b.list ?? a.list,
    },
  };
}
