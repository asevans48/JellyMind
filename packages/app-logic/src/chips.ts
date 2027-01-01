import type { QueryPlan } from '@jellymind/contracts';
import { moodOf } from './moods.ts';

/** One thing the app understood. Taking it away gives `without`. */
export interface Chip { id: string; label: string; without: QueryPlan }

const SORTS = { newest: 'Newest first', rating: 'Best rated first', runtime: 'Shortest first' };

/** The plan as the viewer sees it. */
export function chipsOf(plan: QueryPlan): Chip[] {
  const f = plan.filters;
  const chips: Chip[] = [];
  const add = (id: string, label: string, change: Partial<QueryPlan['filters']>) => chips.push({ id, label, without: { ...plan, filters: { ...f, ...change } } });
  if (plan.intent === 'similar_to' && plan.referenceTitle) {
    chips.push({ id: 'like', label: `Like ${plan.referenceTitle}`, without: { ...plan, intent: 'search', referenceTitle: null } });
  }
  for (const t of f.types) add(`type:${t}`, { Movie: 'Movies', Series: 'Shows', Episode: 'Episodes' }[t], { types: f.types.filter((x) => x !== t) });
  for (const g of f.genres) add(`genre:${g}`, g, { genres: f.genres.filter((x) => x !== g) });
  for (const g of f.notGenres) add(`not:${g}`, `Not ${g}`, { notGenres: f.notGenres.filter((x) => x !== g) });
  for (const p of f.people) add(`person:${p}`, `With ${p}`, { people: f.people.filter((x) => x !== p) });
  for (const p of f.notPeople) add(`not-person:${p}`, `Not with ${p}`, { notPeople: f.notPeople.filter((x) => x !== p) });
  const { yearFrom: from, yearTo: to } = f;
  if (from !== null || to !== null) {
    const label = from === null ? `Before ${(to ?? 0) + 1}` : to === null ? `${from} or later` : from === to ? `${from}` : from % 10 === 0 && to === from + 9 ? `${from}s` : `${from}–${to}`;
    add('years', label, { yearFrom: null, yearTo: null });
  }
  if (f.maxRuntimeMinutes !== null) {
    const m = f.maxRuntimeMinutes;
    add('runtime', `Under ${m >= 60 && m % 60 === 0 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m} min`}`, { maxRuntimeMinutes: null });
  }
  if (f.minRating !== null) add('rating', `Rated ${f.minRating} or more`, { minRating: null });
  if (f.unwatchedOnly) add('unwatched', 'Unwatched', { unwatchedOnly: false });
  if (f.savedOnly) add('saved', 'In my list', { savedOnly: false });
  if (f.list) add('list', f.list, { list: null });
  // Not "not dark": these titles come last, and only the darkest are gone.
  for (const a of plan.avoid) chips.push({ id: `avoid:${a}`, label: moodOf(a) ? `Less ${a}` : `Less about ${a}`, without: { ...plan, avoid: plan.avoid.filter((x) => x !== a) } });
  if (plan.sort !== 'relevance') chips.push({ id: 'sort', label: SORTS[plan.sort], without: { ...plan, sort: 'relevance' } });
  // Last, since it is the least exact. On its own it is just what was typed.
  if (plan.semanticQuery && chips.length) chips.push({ id: 'about', label: `“${plan.semanticQuery}”`, without: { ...plan, semanticQuery: null } });
  return chips;
}

/** Whether a second reading would change what is shown, beyond how the description is worded. */
export const differs = (a: QueryPlan, b: QueryPlan): boolean =>
  JSON.stringify([a.intent, a.referenceTitle, a.filters, a.sort, a.avoid.length]) !== JSON.stringify([b.intent, b.referenceTitle, b.filters, b.sort, b.avoid.length]);
