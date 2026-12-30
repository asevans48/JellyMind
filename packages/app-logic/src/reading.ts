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
}

/** A follow-up such as "only the ones under two hours" adds to what was asked before. */
export function refine(before: QueryPlan, more: QueryPlan): QueryPlan {
  const [a, b] = [before.filters, more.filters];
  return {
    ...before,
    intent: before.intent === 'similar_to' ? 'similar_to' : 'search',
    semanticQuery: [before.semanticQuery, more.semanticQuery].filter(Boolean).join(', ') || null,
    lexicalQuery: before.lexicalQuery ?? more.lexicalQuery,
    sort: more.sort === 'relevance' ? before.sort : more.sort,
    filters: {
      types: b.types.length ? b.types : a.types,
      genres: [...new Set([...a.genres, ...b.genres])], people: [...new Set([...a.people, ...b.people])],
      yearFrom: b.yearFrom ?? (b.yearTo ? null : a.yearFrom), yearTo: b.yearTo ?? (b.yearFrom ? null : a.yearTo),
      maxRuntimeMinutes: b.maxRuntimeMinutes ?? a.maxRuntimeMinutes, minRating: b.minRating ?? a.minRating,
      unwatchedOnly: a.unwatchedOnly || b.unwatchedOnly, savedOnly: a.savedOnly || b.savedOnly, list: b.list ?? a.list,
    },
  };
}
