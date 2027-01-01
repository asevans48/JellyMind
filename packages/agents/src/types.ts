import type { ChannelRules } from '@jellymind/app-logic';

export type ListKind = 'playlist' | 'collection';
export interface Entry {
  id: string;
  title: string;
  /** For an episode, the name of its show. */
  series?: string;
}
export interface ListState {
  id: string;
  kind: ListKind;
  title: string;
  items: Entry[];
  /** Made by rules on the server, which would undo any change. */
  smart: boolean;
  /** Kept on this device and not on the server. */
  local: boolean;
}

/** Everything a task wants to do to one list. Applying it twice does no harm. */
export interface ListChange {
  /** Starts with `new:` until the list has been made. */
  id: string;
  kind: ListKind;
  title: string;
  local: boolean;
  created?: true;
  deleted?: true;
  renamedFrom?: string;
  added: Entry[];
  removed: Entry[];
  /** The whole list in its new order, when that is more than adding at the end. */
  order?: string[];
  /** How many titles it has afterwards. */
  total: number;
  /** Already carried out. */
  done?: true;
}

export const SORTS = ['newest', 'oldest', 'rating', 'title', 'shortest', 'longest', 'random'] as const;
export type SortBy = (typeof SORTS)[number];

/** One thing to do. Lists go by name; "it" is the one worked on last. */
export interface Step {
  do: 'create' | 'add' | 'remove' | 'keep' | 'rename' | 'delete' | 'sort';
  kind?: ListKind;
  list?: string;
  /** The name of a new list, or a list's new name. */
  title?: string;
  /** Which titles, in words. */
  find?: string;
  /** Which titles, by name. */
  titles?: string[];
  by?: SortBy;
}

/**
 * Makes a TV channel. It starts from titles, or follows rules. `like` and `find` are words that may still turn
 * out to be either: `like` was said of titles, and `find` may also describe them.
 */
export interface ChannelStep {
  do: 'channel';
  title?: string;
  like?: string;
  find?: string;
  /** Titles by name. */
  titles?: string[];
  rules?: ChannelRules;
  /** Genres that should not be on it, and moods or themes. */
  notGenres?: string[];
  avoid?: string[];
  unwatched?: boolean;
  /** False plays only the titles it starts from. */
  alike?: boolean;
}
/**
 * Changes one of the viewer's channels: its name, its end, or whether single titles are kept off it. They go by name;
 * without one, the one talked about last is meant.
 */
export interface ChannelEdit {
  do: 'renameChannel' | 'deleteChannel' | 'takeOffChannel' | 'putBackOnChannel';
  channel?: string;
  /** Known for certain, because the viewer was asked. */
  id?: string;
  /** The new name. */
  title?: string;
  /** Every channel of the viewer's own. */
  all?: true;
  /** Which titles, as they were said: "Low Tide and Night Ferry". */
  find?: string;
  /** Which titles, by name. */
  titles?: string[];
  /** Titles that are known for certain, by id. */
  picked?: string[];
}
export type Job = Step | ChannelStep | ChannelEdit;
/** Works on a playlist or collection. */
export const isListStep = (job: Job): job is Step => !['channel', 'renameChannel', 'deleteChannel', 'takeOffChannel', 'putBackOnChannel'].includes(job.do);

export interface ChannelState {
  id: string;
  title: string;
  /** For everyone on the JellyMind server. */
  shared: boolean;
  /** Made by another viewer, who alone may change it, or an administrator. */
  locked: boolean;
}
/** A title that may be on a channel. */
export interface OnChannel extends Entry { year?: number }
/** A new name for a channel, titles that are kept off it or may be on it again, or its end. */
export interface ChannelChange {
  id: string;
  title: string;
  shared: boolean;
  renamedFrom?: string;
  /** Titles that are taken off it. */
  off?: Entry[];
  /** Titles that were taken off, and may be on it again. */
  back?: Entry[];
  deleted?: true;
  done?: true;
  /** What brings a deleted channel back. Only the app knows what is in it. */
  was?: unknown;
  /** It was brought back. */
  undone?: true;
}
/** One of the things a name may have meant. */
export interface Choice { id: string; title: string; kind: ListKind | 'channel' | 'title'; shared?: boolean }

/** A channel as it would be. Nothing is kept until the viewer saves it. */
export interface ChannelPlan {
  /** Starts with `new:` until the channel has been made. */
  id: string;
  title: string;
  /** What it starts from. Empty for one that follows rules. */
  seeds: Entry[];
  /** It fills itself with titles like those. */
  alike: boolean;
  rules?: ChannelRules;
  /** Genres kept off it. */
  notGenres?: string[];
  unwatched?: boolean;
  /** Titles that the viewer took off it again before it was made. */
  without?: Entry[];
  /** Movies and shows on it. */
  total: number;
  /** The first few of them. */
  first: Entry[];
  done?: true;
}

export type TaskState = 'working' | 'waiting' | 'applying' | 'done' | 'failed' | 'stopped' | 'discarded';
export interface LogLine { who: 'you' | 'said' | 'step' | 'problem'; text: string }
export interface Task {
  id: string;
  /** The first thing asked. */
  text: string;
  state: TaskState;
  /** When it was last worked on, in milliseconds. */
  at: number;
  /** The agent that started it. */
  agent?: string;
  log: LogLine[];
  changes: ListChange[];
  /** Channels it wants to make. */
  channels?: ChannelPlan[];
  /** Channels it wants to rename or delete. */
  edits?: ChannelChange[];
  /** What was carried out on lists, for making an agent of it. Channels are not in it: they refill themselves. */
  steps: Step[];
  /** Lists it made, by the name the step gave them. */
  made: { id: string; title: string }[];
  /** The list "it" means. */
  last?: string;
  /** The channel "it" means. Never beside `last`. */
  lastChannel?: string;
  /** The titles that were taken off a channel or put back last, by id: "it" in "put it back". */
  lastTitles?: string[];
  /** A name fitted more than one thing. With an answer, `step` is done to that one, and then the rest. */
  asking?: { step: Step | ChannelEdit; among: Choice[]; rest: Job[]; text: string };
}

export type When = 'manual' | 'daily' | 'library';
/** A job that is done again, by hand or by itself while the app is open. */
export interface Agent {
  id: string;
  name: string;
  instruction: string;
  steps: Step[];
  when: When;
  /** May add, take out and reorder in its own lists without asking. */
  auto: boolean;
  enabled: boolean;
  /** Lists the viewer has let it change, by the name its steps use. */
  lists: { id: string; title: string }[];
  lastRun?: number;
  /** What came of the last run. */
  note?: string;
}
export interface Desk { tasks: Task[]; agents: Agent[] }
