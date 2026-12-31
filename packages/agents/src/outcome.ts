/** What came of a task, in words. No imports that need a language model, so the window can use it too. */
import type { ChannelChange, ListChange, Task, TaskState } from './types.ts';

export const STATES: Record<TaskState, string> = {
  working: 'Working', waiting: 'Waiting for you', applying: 'Saving', done: 'Done', failed: 'Could not be done', stopped: 'Stopped', discarded: 'Discarded',
};
const titles = (n: number) => `${n} ${n === 1 ? 'title' : 'titles'}`;

/** One line about a change, for the log and for agents. */
export function describeChange(c: ListChange): string {
  if (c.deleted) return `Deleted “${c.title}”`;
  if (c.created) return `New ${c.kind} “${c.title}” with ${titles(c.added.length)}`;
  const parts = [
    c.renamedFrom === undefined ? '' : `renamed from “${c.renamedFrom}”`, c.added.length ? `${c.added.length} added` : '',
    c.removed.length ? `${c.removed.length} taken out` : '', c.order ? 'new order' : '',
  ].filter(Boolean);
  return `“${c.title}”: ${parts.join(', ')}`;
}

const names = (all: readonly { title: string }[]) => all.length > 3 ? titles(all.length) : all.map((e) => `“${e.title}”`).join(', ').replace(/, ([^,]*)$/, ' and $1');
/** What came of a change to a channel, one line for each thing that was done. For one that was deleted see the runner, which names all of them at once. */
export function describeEdit({ title, renamedFrom, off = [], back = [] }: ChannelChange): string[] {
  return [
    renamedFrom === undefined ? '' : `“${renamedFrom}” is now called “${title}”`,
    off.length ? `${names(off)} will not be on “${title}”` : '', back.length ? `${names(back)} can be on “${title}” again` : '',
  ].filter(Boolean);
}

/** More changes than this are only counted. */
const NAMED = 2;
/** What came of it: the lists or channels that were changed, or the last thing that was said about it. */
function outcome({ state, changes, edits = [], log }: Task): string {
  const done = state === 'done' ? changes.filter((c) => c.done) : [];
  const channels = state === 'done' ? edits.filter((e) => e.done && !e.undone) : [];
  const last = log.at(-1);
  if (done.length && channels.length) {
    const said = [...done.map(describeChange), ...channels.flatMap((e) => (e.deleted ? [`The channel “${e.title}” was deleted`] : describeEdit(e)))];
    return said.length > NAMED ? `${done.length} ${done.length === 1 ? 'list' : 'lists'} and ${channels.length} ${channels.length === 1 ? 'channel' : 'channels'} changed` : said.join('. ');
  }
  if (done.length > NAMED) return `${done.length} lists changed`;
  const edited = !edits.some((e) => e.deleted) ? channels.flatMap(describeEdit) : [];
  if (edited.length) return edited.length > NAMED ? `${edited.length} changes to your channels` : edited.join('. ');
  return done.length ? done.map(describeChange).join('. ') : last && last.who !== 'you' ? last.text : '';
}
/**
 * Tasks that went on since `known` was noted, for somebody who does not see it. In the console (`here`) that is every
 * step. Elsewhere it is only what has come to an end or waits for the viewer, and of an agent, which nobody is waiting
 * for, only what went wrong or needs an answer.
 */
export function newsOf(known: ReadonlyMap<string, TaskState>, tasks: readonly Task[], here: boolean): string {
  return tasks.filter(({ id, state, agent }) => {
    if (state === known.get(id) || state === 'applying') return false;
    return here || state === 'waiting' || state === 'failed' || (state === 'done' && !agent);
  }).map((t) => [`${STATES[t.state]}: ${t.text}`, outcome(t)].filter(Boolean).join('. ')).join('. ');
}
