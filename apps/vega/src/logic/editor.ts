import {
  channelTitles, choicesFor, decadeLabel, KINDS, leaveOutFor, ratingLabel, REACH, REACH_MEANS, runtimeLabel, toggled, withRules, wordsFor, LONGEST_NAME,
  type Card, type ChannelDraft, type ChannelRules, type Facet, type Kind,
} from '@jellymind/app-logic';

/** One thing to choose, and the channel once it is chosen or taken back. */
export interface Choice {
  label: string;
  on: boolean;
  /** How many titles it is about. Not for one that says how the others count. */
  count?: number;
  /** On a line of its own, before the others. */
  apart?: boolean;
  next: ChannelDraft;
}
export type LineId = 'name' | 'type' | 'genres' | 'alike' | 'reach' | 'leave' | 'decades' | 'ratings' | 'runtimes' | 'off' | 'unwatched';
/** One line of the page that makes or changes a channel. */
export interface Line {
  id: LineId;
  label: string;
  /** What is chosen, in words. */
  value: string;
  /** What that means. */
  means?: string | undefined;
  choices?: Choice[];
  /** For one that is on or off: the channel after Select. */
  next?: ChannelDraft;
}

/** What a channel is called that its maker gave no name. Typing one with a remote is work, and its rules say what it is. */
export const nameOf = (c: ChannelDraft): string => (c.title.trim() || (c.rules ? wordsFor(c.rules) : '')).slice(0, LONGEST_NAME);

const many = (labels: readonly string[], none: string) => (!labels.length ? none : labels.length > 2 ? `${labels[0]} and ${labels.length - 1} more` : labels.join(', '));

/** The lines for this channel, as the desktop's editor has them. `taken` are the titles that were off it when the page opened: one that is put back stays in sight. */
export function linesOf(c: ChannelDraft, titles: readonly Card[], taken: readonly string[] = []): Line[] {
  const { rules } = c;
  const lines: Line[] = [{ id: 'name', label: 'Name', value: c.title, means: rules && !c.title.trim() ? `Without a name of its own it is called “${nameOf(c)}”.` : undefined }];
  if (rules) {
    const all = choicesFor(titles, c);
    const pick = <T,>(chosen: readonly T[] | undefined, facets: readonly Facet<T>[], label: (v: T) => string, change: (v: T[]) => ChannelRules): Choice[] =>
      facets.map(({ value, count }) => ({ label: label(value), count, on: chosen?.includes(value) ?? false, next: withRules(c, change(toggled(chosen, value))) }));
    const range = <K extends 'decades' | 'ratings' | 'runtimes'>(id: K, label: string, say: (v: number | null) => string) => {
      // With one value there is nothing to choose.
      if (all[id].length > 1 || rules[id]?.length) lines.push({ id, label, value: many((rules[id] ?? []).map(say), 'Any'), choices: pick(rules[id], all[id], say, (v) => ({ [id]: v })) });
    };
    const kind: Kind = rules.type ?? 'all';
    lines.push({ id: 'type', label: 'Type', value: KINDS.find(([k]) => k === kind)?.[1] ?? '', choices: KINDS.map(([k, label]) => ({ label, on: k === kind, next: withRules(c, { type: k === 'all' ? undefined : k }) })) });
    if (all.genres.length || rules.genres?.length) {
      lines.push({
        id: 'genres', label: 'Genres', value: rules.genres && rules.genres.length > 1 && rules.genres.length < 3 ? rules.genres.join(rules.anyGenre ? ' or ' : ' and ') : many(rules.genres ?? [], 'Any'),
        choices: [
          { label: 'Any of these', apart: true, on: !!rules.anyGenre, next: withRules(c, { anyGenre: true }) }, { label: 'All of these', apart: true, on: !rules.anyGenre, next: withRules(c, { anyGenre: false }) },
          ...pick(rules.genres, all.genres, (g) => g, (genres) => ({ genres })),
        ],
      });
    }
    leave();
    range('decades', 'Year', decadeLabel);
    range('ratings', 'Rating', ratingLabel);
    range('runtimes', 'Runtime', runtimeLabel);
  } else {
    lines.push({ id: 'alike', label: 'Add titles like these', value: c.alike ? 'On' : 'Off', next: { ...c, alike: !c.alike } as ChannelDraft, means: 'The channel fills itself with movies and shows like those it starts from, also with those added to your library later.' });
    if (c.alike) {
      const reach = c.reach ?? 'normal';
      lines.push({ id: 'reach', label: 'How close', value: REACH.find(([r]) => r === reach)?.[1] ?? '', means: REACH_MEANS, choices: REACH.map(([r, label]) => ({ label, on: r === reach, next: { ...c, reach: r } })) });
      leave();
    }
  }
  if (taken.length) {
    const byId = new Map(titles.map((t) => [t.id, t.title]));
    const off = taken.filter((id) => byId.has(id));
    const still = off.filter((id) => c.without?.includes(id));
    if (off.length) {
      lines.push({
        id: 'off', label: 'Taken off', value: many(still.flatMap((id) => byId.get(id) ?? []), 'None'), means: 'What is ticked is not on this channel. Select puts it back.',
        choices: off.map((id) => ({ label: byId.get(id) ?? '', on: still.includes(id), next: { ...c, without: toggled(c.without, id) } })),
      });
    }
  }
  lines.push({ id: 'unwatched', label: 'Only what I have not watched', value: c.unwatched ? 'On' : 'Off', next: { ...c, unwatched: !c.unwatched }, means: c.unwatched ? 'What you have watched leaves the channel.' : 'The channel never ends: a show that is finished starts again.' });
  return lines;

  function leave(): void {
    const all = leaveOutFor(titles, c);
    if (!all.length) return;
    const not = c.notGenres ?? [];
    lines.push({
      id: 'leave', label: 'Leave out', value: many(not.map((g) => `Not ${g}`), 'Nothing'), means: 'A title that has one of these genres stays off, also one that is added to your library later.',
      choices: all.map(({ value, count }) => ({ label: `Not ${value}`, count, on: not.includes(value), next: { ...c, notGenres: toggled(not, value) } })),
    });
  }
}

/** Whether it can be saved: a channel has a name, and something to start from. */
export const mayBeSaved = (c: ChannelDraft, titles: readonly Card[]): boolean => nameOf(c) !== '' && (!!c.rules || channelTitles(titles, { items: c.items ?? [] }).length > 0);
