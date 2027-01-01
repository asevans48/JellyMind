import { z } from 'zod';

/** What a prompt means. Produced by the fast-path grammar, the LLM planner, or heuristics. */
export const QueryPlanSchema = z.object({
  intent: z.enum(['search', 'play', 'resume', 'continue_series', 'similar_to', 'refine', 'control', 'question']),
  semanticQuery: z.string().nullable().describe('Mood, theme or plot in plain words, for vector search'),
  lexicalQuery: z.string().nullable().describe('Exact words such as titles or names, for full-text search'),
  referenceTitle: z.string().nullable().describe('Title the request refers to, for play, resume or similar_to'),
  /** Ranked lower, and gone when this is what a title is about. */
  avoid: z.array(z.string()).default([]).describe('Moods or themes the titles should not have'),
  filters: z.object({
    types: z.array(z.enum(['Movie', 'Series', 'Episode'])),
    genres: z.array(z.string()),
    /** Titles of these do not appear. A plan from before this existed has none. */
    notGenres: z.array(z.string()).default([]).describe('Genres to leave out'),
    people: z.array(z.string()),
    /** Titles with any of them do not appear. A plan from before this existed has none. */
    notPeople: z.array(z.string()).default([]).describe('Actors and directors to leave out'),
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

/** The same as a language model has to fill it in: with every field there, since what may be missing is missed. */
export const AskedPlanSchema = QueryPlanSchema.extend({
  avoid: QueryPlanSchema.shape.avoid.unwrap(),
  filters: QueryPlanSchema.shape.filters.extend({ notGenres: QueryPlanSchema.shape.filters.shape.notGenres.unwrap(), notPeople: QueryPlanSchema.shape.filters.shape.notPeople.unwrap() }),
});

export const EMPTY_PLAN: QueryPlan = {
  intent: 'search', semanticQuery: null, lexicalQuery: null, referenceTitle: null, sort: 'relevance', avoid: [],
  filters: {
    types: [], genres: [], notGenres: [], people: [], notPeople: [], yearFrom: null, yearTo: null, maxRuntimeMinutes: null, minRating: null, unwatchedOnly: false,
    savedOnly: false, list: null,
  },
};
