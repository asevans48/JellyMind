import { z } from 'zod';

/** What a prompt means. Produced by the fast-path grammar, the LLM planner, or heuristics. */
export const QueryPlanSchema = z.object({
  intent: z.enum(['search', 'play', 'resume', 'continue_series', 'similar_to', 'refine', 'control', 'question']),
  semanticQuery: z.string().nullable().describe('Mood, theme or plot in plain words, for vector search'),
  lexicalQuery: z.string().nullable().describe('Exact words such as titles or names, for full-text search'),
  referenceTitle: z.string().nullable().describe('Title the request refers to, for play, resume or similar_to'),
  filters: z.object({
    types: z.array(z.enum(['Movie', 'Series', 'Episode'])),
    genres: z.array(z.string()),
    people: z.array(z.string()),
    yearFrom: z.number().int().nullable(),
    yearTo: z.number().int().nullable(),
    maxRuntimeMinutes: z.number().int().nullable(),
    minRating: z.number().nullable().describe('Out of 10'),
    unwatchedOnly: z.boolean(),
    savedOnly: z.boolean().describe('Only titles in the list of saved titles'),
    list: z.string().nullable().describe('Name of a known collection or playlist'),
  }),
  sort: z.enum(['relevance', 'newest', 'rating', 'runtime']),
});
export type QueryPlan = z.infer<typeof QueryPlanSchema>;

export const EMPTY_PLAN: QueryPlan = {
  intent: 'search', semanticQuery: null, lexicalQuery: null, referenceTitle: null, sort: 'relevance',
  filters: {
    types: [], genres: [], people: [], yearFrom: null, yearTo: null, maxRuntimeMinutes: null, minRating: null, unwatchedOnly: false,
    savedOnly: false, list: null,
  },
};
