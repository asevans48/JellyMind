import type { AiProvider } from '@jellymind/ai';
import { asLikely, nameless, partOf, pick, sameName } from './channel-names.ts';
import { Draft, listName, plain, Refusal, same, type Rules } from './draft.ts';
import { describeChange, describeEdit } from './outcome.ts';
import { planSteps } from './planner.ts';
import { makesChannel, readSteps, takeCount } from './steps.ts';
import { fitting, namesIn } from './title-names.ts';
import { isListStep } from './types.ts';
import type { Agent, ChannelChange, ChannelEdit, ChannelPlan, ChannelState, ChannelStep, Choice, Desk, Entry, Job, ListChange, ListKind, ListState, OnChannel, SortBy, Step, Task, When } from './types.ts';

export interface Found {
  entries: Entry[];
  /** Named or filtered, as against the closest to a description. */
  certain: boolean;
}
/** What tasks need from the app. */
export interface World {
  lists(): ListState[];
  rules(): Rules;
  /** `within` searches only these titles. */
  find(text: string, options: { kind: ListKind; within?: string[] }): Promise<Found>;
  /** Titles by name. */
  named(titles: string[], kind: ListKind): Promise<{ entries: Entry[]; missing: string[] }>;
  /** The same titles in a form this kind of list can hold. */
  suit(entries: Entry[], kind: ListKind): Promise<Entry[]>;
  sort(ids: string[], by: SortBy): string[];
  /** Carries out a change and answers the id of the list. */
  apply(change: ListChange): Promise<string>;
  /**
   * Works out a channel without making it. `notes` are what the viewer should know about how it was read.
   * With `loose`, words that name no title are searched for. Without it they are refused, for a language model to look at.
   */
  channel(step: ChannelStep, loose: boolean): Promise<{ plan: Omit<ChannelPlan, 'id'>; notes: string[] }>;
  /** Makes it and answers its id. */
  makeChannel(plan: ChannelPlan): Promise<string>;
  /** The viewer's own channels, and those for everyone. */
  channels(): ChannelState[];
  /** Names of the channels made from what the viewer watches, which nobody can change. */
  automatic(): Promise<string[]>;
  /** What is on a channel that is there, or would be on one that is not made yet. `off` was taken off it, and `starts` is what it starts from. */
  onChannel(channel: string | ChannelPlan): Promise<{ on: OnChannel[]; off: OnChannel[]; starts: readonly string[] }>;
  /** Which of these a name with a slip in it means. */
  slip(name: string, among: readonly Entry[]): Entry | undefined;
  /** Renames or deletes one, or takes titles off it. Answers what brings a deleted one back. */
  applyChannel(change: ChannelChange): Promise<unknown>;
  restoreChannel(was: unknown): Promise<void>;
  /** For the language model: the genres of the library, and names of titles that may suit a request. */
  offer(request: string): Promise<{ genres: string[]; titles: string[] }>;
  llm(): Pick<AiProvider, 'chatJson'> | undefined;
  /** Titles can be found, so agents may run. */
  ready(): boolean;
  save(desk: Desk): void;
  changed(): void;
  /** A sentence for the viewer about an unexpected error. */
  explain(e: unknown): string;
}

const DAY = 24 * 3600_000;
const SOON = 10 * 60_000;
const TASKS_KEPT = 60;
const ROUNDS = 3;
/** As many as fit a description before the matches get loose. */
const CLOSEST = 20;
const HELP = 'That was not clear. Try “create a playlist called Rainy days with cosy comedies”, “add Night Ferry to Rainy days” or “sort Rainy days by rating”.';
const EDIT_HELP = 'That was not clear. Try “rename the … channel to …”, “delete the … channel”, “take … off the … channel” or “make a channel like …”.';
const CHANNEL_HELP = 'Say what the channel should play. Try “make a channel like” and the name of a show you have, “make a 90s comedy channel”, or “make a channel called Popcorn with” and a few titles.';

/** "Everything in …", for copying a list. */
const ALL_OF = /^(?:everything|all|all of it|(?:all )?(?:the )?(?:movies|films|shows|titles|contents))(?: that(?: i|['’])s)? (?:in|from|on|of) (.+)$/i;
const titles = (n: number) => `${n} ${n === 1 ? 'title' : 'titles'}`;
/** As long as the editor lets it be. */
const LONGEST_NAME = 100;
const NAMED = 8;
/** Titles of a channel that are shown before it is made. */
const FIRST = 12;
const quoted = (all: readonly string[], most = Infinity) => {
  const shown = all.slice(0, most).map((n) => `“${n}”`);
  return [...shown, ...(all.length > most ? [`${all.length - most} more`] : [])].join(', ').replace(/, ([^,]*)$/, ' and $1');
};
/** Says which kind of list it is about. */
const LIST_WORD = /\b(?:play ?list|collection|list)\b/i;
const CHANNEL_WORD = /\b(?:channel|station)s?\b/i;
/** More than one thing was meant. Neither the app nor a language model may choose. */
class Question extends Refusal {
  readonly step: Step | ChannelEdit;
  readonly among: Choice[];
  constructor(step: Step | ChannelEdit, among: Choice[]) {
    const kinds = new Set(among.map((c) => c.kind));
    const each = among.map((c) => (kinds.size > 1 ? `the ${c.kind} “${c.title}”` : `“${c.title}”${c.shared ? ', which is for everyone' : ''}`));
    const twins = new Set(among.map((c) => `${c.kind} ${plain(c.title)} ${c.shared ?? false}`)).size === 1;
    super(twins ? `You have ${among.length} channels called “${among[0]?.title}”. Open the one you mean on the Channels page, and change it there`
      : `Which one do you mean: ${each.slice(0, -1).join(', ')} or ${each.at(-1)}?`);
    this.step = step;
    this.among = twins ? [] : among;
  }
}
/** A channel as it would be after what was asked so far. */
type Now = ChannelState & { /** Its name today, when it is to get another. */ was?: string; plan?: ChannelPlan };

const choice = (c: Now): Choice => ({ id: c.id, title: c.title, kind: 'channel', ...(c.shared ? { shared: true } : {}) });
const isChannel = (title: string) => `“${title}” is a channel. Say “the channel ${title}” if you mean that one`;
/** What was said, without the words around it. */
const shortName = (name: string) => listName(name).replace(/(?<=\S)\s+(?:(?:tv|television)\s+)?(?:channels?|stations?)$/i, '').replace(/^["“”']+|["“”']+$/g, '');
/** The same thing done to a list, and to a channel. */
const TWINS = [['deleteChannel', 'delete'], ['renameChannel', 'rename'], ['takeOffChannel', 'remove'], ['putBackOnChannel', 'add']] as const;
const listStep = ({ do: what, title, find, titles: names }: ChannelEdit, list: Pick<ListState, 'title' | 'kind'>): Step => ({
  do: TWINS.find(([channel]) => channel === what)?.[1] ?? 'rename', list: `${list.title} ${list.kind}`, ...(title ? { title } : {}), ...(find ? { find } : {}), ...(names ? { titles: names } : {}),
});
const channelEdit = ({ do: what, title, find, titles: names }: Step, id: string): ChannelEdit => ({
  do: TWINS.find(([, list]) => list === what)?.[0] ?? 'renameChannel', id, ...(title ? { title } : {}), ...(find ? { find: find.replace(/(?<=\S)\s+back$/i, '') } : {}), ...(names ? { titles: names } : {}),
});
const aboutTitles = ({ do: what }: ChannelEdit) => what === 'takeOffChannel' || what === 'putBackOnChannel';
/** The step, once it is known what it is about. */
function chosen(step: Step | ChannelEdit, { id, title, kind }: Choice): Job {
  if (kind === 'title') return isListStep(step) ? step : { ...step, picked: [...(step.picked ?? []), id] };
  if (kind !== 'channel') return isListStep(step) ? { ...step, list: `${title} ${kind}` } : listStep(step, { title, kind });
  if (!isListStep(step)) return { ...step, id };
  return channelEdit(step, id);
}

/** Something is left for the viewer to save. */
const open = (t: Task): boolean => t.changes.some((c) => !c.done) || (t.channels ?? []).some((c) => !c.done) || (t.edits ?? []).some((c) => !c.done);

export class Runner {
  readonly #world: World;
  readonly #desk: Desk;
  readonly #running = new Map<string, AbortController>();
  /** One at a time, so two tasks never work from the same picture of a list. */
  #queue: Promise<void> = Promise.resolve();

  constructor(world: World, desk: Desk = { tasks: [], agents: [] }) {
    this.#world = world;
    this.#desk = desk;
    for (const t of desk.tasks) {
      if (t.state !== 'working' && t.state !== 'applying') continue;
      t.state = 'stopped';
      t.log.push({ who: 'problem', text: 'JellyMind was closed before this was finished' });
    }
  }
  /** Newest first. */
  view(): Desk {
    return { tasks: this.#desk.tasks.toReversed().toSorted((a, b) => b.at - a.at), agents: this.#desk.agents };
  }
  /** Stops everything, when the viewer signs out. */
  close(): void {
    for (const c of this.#running.values()) c.abort();
  }
  /** For tests: waits for what has been started. */
  idle(): Promise<void> {
    return this.#queue;
  }

  #save(): void {
    if (this.#desk.tasks.length > TASKS_KEPT) {
      const old = this.#desk.tasks.filter((t) => t.state !== 'waiting' && !this.#running.has(t.id)).toSorted((a, b) => a.at - b.at);
      const drop = new Set(old.slice(0, this.#desk.tasks.length - TASKS_KEPT).map((t) => t.id));
      this.#desk.tasks = this.#desk.tasks.filter((t) => !drop.has(t.id));
    }
    this.#world.save(this.#desk);
    this.#world.changed();
  }
  #task(id: string): Task {
    const t = this.#desk.tasks.find((x) => x.id === id);
    if (!t) throw new Refusal('That task is gone');
    return t;
  }
  #agent(id: string): Agent {
    const a = this.#desk.agents.find((x) => x.id === id);
    if (!a) throw new Refusal('That agent is gone');
    return a;
  }

  // Tasks

  start(text: string): string {
    const task: Task = { id: crypto.randomUUID(), text, state: 'working', at: Date.now(), log: [{ who: 'you', text }], changes: [], steps: [], made: [] };
    this.#desk.tasks.push(task);
    this.#run(task, (signal) => this.#answer(task, text, signal));
    return task.id;
  }
  /** Adds to a task, or corrects it. */
  reply(id: string, text: string): void {
    const task = this.#task(id);
    if (task.state === 'working' || task.state === 'applying') throw new Refusal('It is still working');
    task.log.push({ who: 'you', text });
    if (task.state === 'done' || task.state === 'discarded') [task.changes, task.channels, task.edits] = [[], [], []];
    task.state = 'working';
    this.#run(task, (signal) => this.#answer(task, text, signal));
  }
  stop(id: string): void {
    const task = this.#task(id);
    // Changes that are being saved are not cut off half way.
    if (task.state !== 'working') return;
    this.#running.get(id)?.abort();
    task.state = 'stopped';
    this.#save();
  }
  discard(id: string): void {
    const task = this.#task(id);
    if (task.state !== 'waiting') return;
    task.state = 'discarded';
    this.#noteFor(task, 'You turned down the last changes');
    this.#save();
  }
  remove(id: string): void {
    this.stop(id);
    this.#desk.tasks = this.#desk.tasks.filter((t) => t.id !== id || t.state === 'applying');
    this.#save();
  }
  approve(id: string): void {
    const task = this.#task(id);
    if (task.state !== 'waiting') return;
    task.state = 'applying';
    this.#run(task, () => this.#carryOut(task));
  }

  /** Brings back the channels that a task deleted. */
  undo(id: string): Promise<void> {
    const task = this.#task(id);
    const work = this.#queue.then(async () => {
      const back: string[] = [];
      try {
        for (const e of task.edits ?? []) {
          if (!e.deleted || !e.done || e.undone || e.was === undefined) continue;
          await this.#world.restoreChannel(e.was);
          e.undone = true;
          delete e.was;
          back.push(e.title);
        }
      } finally {
        if (back.length) task.log.push({ who: 'said', text: `${quoted(back)} ${back.length === 1 ? 'is' : 'are'} back on your Channels page` });
        this.#save();
      }
    });
    this.#queue = work.catch(() => {});
    return work;
  }

  #run(task: Task, work: (signal: AbortSignal) => Promise<void>): void {
    const control = new AbortController();
    this.#running.set(task.id, control);
    task.at = Date.now();
    this.#save();
    this.#queue = this.#queue.then(async () => {
      if (control.signal.aborted) return;
      try {
        await work(control.signal);
      } catch (e) {
        if (control.signal.aborted) return;
        task.log.push({ who: 'problem', text: this.#explain(e) });
        // What is left can be tried again.
        task.state = open(task) ? 'waiting' : 'failed';
        this.#noteFor(task, this.#explain(e));
      }
    }).finally(() => {
      if (this.#running.get(task.id) === control) this.#running.delete(task.id);
      task.at = Date.now();
      this.#save();
    });
  }
  #explain(e: unknown): string {
    return e instanceof Refusal ? e.message : this.#world.explain(e);
  }

  async #answer(task: Task, text: string, signal: AbortSignal): Promise<void> {
    const draft = new Draft(this.#world.lists(), this.#world.rules(), task.changes);
    const llm = this.#world.llm();
    const { asking } = task;
    delete task.asking;
    const meant = asking && pick(text, asking.among);
    const channel = (name: string) => !nameless(name) && this.#channels(task).some((c) => sameName(name, c.title) || (c.was !== undefined && sameName(name, c.was)));
    let steps: Job[] | undefined = asking && meant ? [chosen(asking.step, meant), ...asking.rest]
      : readSteps(text, (name) => draft.find(name) !== undefined, task.last !== undefined && draft.get(task.last) !== undefined, { known: channel, last: task.lastChannel !== undefined });
    let problems: string[] = [];
    // The plain reading first. It is quick, and the same every time.
    if (steps) problems = await this.#steps(task, draft, steps, signal, { loose: !llm });
    else if (!llm) {
      if (asking) {
        task.asking = asking;
        throw new Refusal(asking.text);
      }
      const words = /^(?:please )?(?:delete|remove|get rid of) (.+?)[.!]*$/i.exec(text.trim())?.[1];
      const there = words === undefined ? undefined : this.#channels(task).find((c) => sameName(c.title, words));
      throw new Refusal(there ? isChannel(there.title) : makesChannel(text) ? CHANNEL_HELP : CHANNEL_WORD.test(text) ? EDIT_HELP : HELP);
    }
    const channels = steps?.filter((s) => s.do === 'channel') ?? [];
    const offer = llm && (problems.length || !steps) && /\b(?:channel|station)\b/i.test(text) ? await this.#world.offer(text) : undefined;
    let said = false;
    for (let round = 0; (problems.length || !steps) && !task.asking && round < ROUNDS; round++) {
      if (!llm) break;
      const plan = await planSteps(llm, {
        lists: draft.all(), last: task.last === undefined ? undefined : draft.get(task.last), channels: this.#channels(task),
        lastChannel: this.#channels(task).find((c) => c.id === task.lastChannel), log: task.log.slice(0, -1), request: text, problems, offer,
      }, signal).catch((e: unknown) => {
        // The plain reading's own problem says more than a failed second opinion.
        if (steps && !signal.aborted) return undefined;
        throw e;
      });
      if (signal.aborted) return;
      if (!plan) break;
      steps ??= [];
      if (!plan.steps.length) {
        if (plan.say) task.log.push({ who: 'said', text: plan.say });
        said = plan.say !== '';
        break;
      }
      problems = await this.#steps(task, draft, plan.steps, signal, { loose: true, request: text });
      if (signal.aborted) return;
    }
    said ||= task.asking !== undefined;
    // The model was of no help, so the plain reading does what it can.
    if (llm && problems.length && !said && channels.length && !task.channels?.some((c) => !c.done)) problems = await this.#steps(task, draft, channels, signal, { loose: true });
    if (signal.aborted) return;
    task.log.push(...problems.map((p) => ({ who: 'problem' as const, text: p })));
    task.changes = draft.changes();
    if (task.changes.length || open(task)) task.state = 'waiting';
    else {
      task.state = problems.length ? 'failed' : 'done';
      if (!problems.length && !said) task.log.push({ who: 'said', text: 'Nothing needed changing' });
    }
  }

  /** Works steps into the draft and answers what went wrong. */
  async #steps(task: Task, draft: Draft, steps: readonly Job[], signal: AbortSignal, { agent, loose = false, request }: { agent?: Agent; loose?: boolean; /** What the steps of a language model were made from. */ request?: string } = {}): Promise<string[]> {
    const problems: string[] = [];
    for (const step of steps) {
      if (signal.aborted) break;
      try {
        const line = await this.#one(task, draft, step, signal, { agent, loose, request });
        if (signal.aborted) break;
        task.log.push({ who: 'step', text: line });
        if (!agent && isListStep(step)) task.steps.push(step);
      } catch (e) {
        if (e instanceof Question) {
          if (!e.among.length) problems.push(e.message);
          else {
            task.log.push({ who: 'said', text: e.message });
            // The other steps may be about the same one, so they wait for the answer.
            task.asking = { step: e.step, among: e.among, rest: steps.slice(steps.indexOf(step) + 1), text: e.message };
          }
          break;
        }
        problems.push(this.#explain(e));
        // Later steps would work on the wrong list.
        if (step.do === 'create' || step.do === 'channel') break;
      }
      this.#world.changed();
    }
    return problems;
  }

  async #one(task: Task, draft: Draft, step: Job, signal: AbortSignal, { agent, loose, request = '' }: { agent: Agent | undefined; loose: boolean; request: string | undefined }): Promise<string> {
    if (step.do === 'channel') return this.#channel(task, step, loose, signal);
    if (isListStep(step)) {
      // A model leaves out the word "playlist" that the viewer did say.
      if (!agent && !LIST_WORD.test(request)) this.#orChannel(task, draft, step);
      return this.#step(task, draft, step, agent);
    }
    return this.#edit(task, draft, step, request);
  }

  /** The channels as they would be, with those that are not made yet. */
  #channels(task: Task): Now[] {
    const edits = new Map((task.edits ?? []).filter((e) => !e.done).map((e) => [e.id, e]));
    const real = this.#world.channels().flatMap((c): Now[] => {
      const e = edits.get(c.id);
      return e?.deleted ? [] : [e?.renamedFrom !== undefined ? { ...c, title: e.title, was: c.title } : c];
    });
    return [...real, ...(task.channels ?? []).filter((c) => !c.done).map((plan): Now => ({ id: plan.id, title: plan.title, shared: false, locked: false, plan }))];
  }
  /** "Delete Laughs", when both a list and a channel are called that. */
  #orChannel(task: Task, draft: Draft, step: Step): void {
    if (!TWINS.some(([, does]) => does === step.do) || step.list === undefined || LIST_WORD.test(step.list)) return;
    const name = step.list;
    const list = draft.find(name);
    const channels = this.#channels(task).filter((c) => sameName(c.title, name));
    if (!channels.length) return;
    if (!list) throw new Refusal(isChannel(channels[0]?.title ?? name));
    throw new Question(step, [{ id: list.id, title: list.title, kind: list.kind }, ...channels.map(choice)]);
  }
  /** The channel a step means. Never one of several. */
  async #meant(task: Task, lists: readonly ListState[], step: ChannelEdit): Promise<Now | ListState> {
    const all = this.#channels(task);
    const { channel: name, id } = step;
    if (id !== undefined) {
      const found = all.find((c) => c.id === id);
      if (!found) throw new Refusal('That channel is not there any more');
      return found;
    }
    if (name === undefined || nameless(name)) {
      const own = all.filter((c) => !c.locked);
      const titled = name === undefined ? [] : all.filter((c) => sameName(c.title, name));
      const found = all.find((c) => c.id === task.lastChannel) ?? (titled.length === 1 ? titled[0] : name !== undefined && own.length === 1 ? own[0] : undefined);
      if (found) return found;
      if (own.length > 1 && own.length <= NAMED) throw new Question(step, own.map(choice));
      throw new Refusal(own.length ? `Say which channel you mean. You have ${quoted(own.map((c) => c.title), NAMED)}` : 'You have no channels of your own yet');
    }
    const list = lists.find((l) => plain(l.title) === plain(name));
    const settle = (fits: Now[]): Now | undefined => {
      if (fits.length > 1) throw new Question(step, fits.map(choice));
      return fits[0];
    };
    const exact = all.filter((c) => sameName(c.title, name) || (c.was !== undefined && sameName(c.was, name)));
    if (exact.length && list) throw new Question(step, [{ id: list.id, title: list.title, kind: list.kind }, ...exact.map(choice)]);
    if (exact.length) return settle(exact) as Now;
    // "Delete Space Station" is about the playlist of that name.
    if (list) return list;
    const automatic = await this.#world.automatic();
    const made = automatic.find((t) => sameName(t, name));
    const found = made === undefined ? settle(all.filter((c) => partOf(name, c.title))) : undefined;
    if (found) return found;
    const alike = made ?? automatic.find((t) => partOf(name, t));
    if (alike !== undefined) throw new Refusal(`“${alike}” is made for you from what you watch, so it cannot be ${aboutTitles(step) ? 'changed' : 'renamed or deleted'}. “Keep this channel” on its page makes one of your own`);
    throw new Refusal(all.length ? `There is no channel called “${shortName(name)}”. You have ${quoted(all.map((c) => c.title), NAMED)}` : `There is no channel called “${shortName(name)}”. You have no channels of your own yet`);
  }
  /** Puts a new name for a channel, or its end, in the task. */
  async #edit(task: Task, draft: Draft, step: ChannelEdit, request: string): Promise<string> {
    if (step.all) {
      const all = this.#channels(task).filter((c) => !c.plan);
      const own = all.filter((c) => !c.shared);
      const rest = all.filter((c) => c.shared);
      if (!own.length) throw new Refusal(rest.length ? `You have no channels that are only yours. For everyone there is ${quoted(rest.map((c) => c.title), NAMED)}, which you can delete by name` : 'You have no channels of your own to delete');
      for (const c of own) this.#put(task, c, { title: c.was ?? c.title, deleted: true });
      delete task.lastChannel;
      if (rest.length) task.log.push({ who: 'said', text: `Left alone, because ${rest.length === 1 ? 'it is' : 'they are'} for everyone: ${quoted(rest.map((c) => c.title), NAMED)}. Name one to delete it` });
      return `Delete ${own.length === 1 ? 'your only channel' : `all ${own.length} of your channels`}: ${quoted(own.map((c) => c.title))}`;
    }
    const c = await this.#meant(task, CHANNEL_WORD.test(request) ? [] : draft.all(), step);
    if ('items' in c) return this.#step(task, draft, listStep(step, c), undefined);
    // Where the viewer's words fit another as well, a model has guessed.
    const others = step.channel === undefined ? [] : asLikely(request, c, this.#channels(task));
    if (others.length) throw new Question(step, [c, ...others].map(choice));
    if (c.locked) throw new Refusal(`“${c.title}” is for everyone. Only whoever made it, or an administrator, can change it`);
    delete task.last;
    task.lastChannel = c.id;
    if (step.do === 'deleteChannel') {
      if (c.plan) task.channels = (task.channels ?? []).filter((p) => p !== c.plan);
      else this.#put(task, c, { title: c.was ?? c.title, deleted: true });
      delete task.lastChannel;
      return c.plan ? `Channel “${c.title}” will not be made` : `Delete the channel “${c.title}”`;
    }
    if (aboutTitles(step)) return this.#titles(task, c, step);
    const title = step.title?.trim();
    if (!title) throw new Refusal(`Say what “${c.title}” should be called, such as “call it Laughs”`);
    if (title.length > LONGEST_NAME) throw new Refusal(`The name of a channel can have at most ${LONGEST_NAME} characters`);
    if (title === c.title) return `“${c.title}” keeps its name`;
    // The editor allows it as well, but it is seldom what somebody wants.
    if (this.#channels(task).some((o) => o.id !== c.id && same(o.title, title))) task.log.push({ who: 'said', text: `There already is a channel called “${title}”, so there would be two` });
    if (c.plan) c.plan.title = title;
    else this.#amend(task, c, title === c.was ? { title, renamedFrom: undefined } : { title, renamedFrom: c.was ?? c.title });
    return `Channel “${c.title}” becomes “${title}”`;
  }
  /** What a task does to a channel is one thing, however many steps it took. */
  #put(task: Task, c: Now, change: Omit<ChannelChange, 'id' | 'shared'>): void {
    task.edits = [...(task.edits ?? []).filter((e) => e.done || e.id !== c.id), { id: c.id, shared: c.shared, ...change }];
  }
  /** Adds to that, and leaves nothing when one step undoes another. */
  #amend(task: Task, c: Now, more: { title?: string; renamedFrom?: string | undefined; off?: Entry[]; back?: Entry[] }): void {
    const { title, renamedFrom, off = [], back = [] } = { title: c.title, ...(task.edits ?? []).find((e) => !e.done && e.id === c.id), ...more };
    if (renamedFrom === undefined && !off.length && !back.length) task.edits = (task.edits ?? []).filter((e) => e.done || e.id !== c.id);
    else this.#put(task, c, { title, ...(renamedFrom === undefined ? {} : { renamedFrom }), ...(off.length ? { off } : {}), ...(back.length ? { back } : {}) });
  }

  /** Takes single titles off a channel, or lets them back on. */
  async #titles(task: Task, c: Now, step: ChannelEdit): Promise<string> {
    const take = step.do === 'takeOffChannel';
    const pending = (task.edits ?? []).find((e) => !e.done && e.id === c.id);
    const { on, off, starts } = await this.#world.onChannel(c.plan ?? c.id);
    const without = <T extends Entry>(all: readonly T[], these: readonly Entry[] = []) => all.filter((e) => !these.some((t) => t.id === e.id));
    // As it would be after what was asked so far.
    const now = { on: [...without(on, pending?.off), ...without(pending?.back ?? [], on)], off: [...without(off, pending?.back), ...without(pending?.off ?? [], off)] };
    const [from, there] = take ? [now.on, now.off] : [now.off, now.on];

    const found = from.filter((e) => step.picked?.includes(e.id));
    const [already, missing]: [Entry[], string[]] = [[], []];
    // "Put it back". There are movies with such a name too.
    const it = step.find !== undefined && /^(?:it|that|that one|them|those)$/i.test(step.find) && !fitting(step.find, from).length;
    if (it) found.push(...from.filter((e) => task.lastTitles?.includes(e.id)));
    const names = it ? [] : (step.titles ?? (step.find ? [step.find] : [])).flatMap((words) => namesIn(words, from));
    for (const [i, name] of names.entries()) {
      const fits = fitting(name, from);
      if (fits.length > NAMED) throw new Refusal(`“${name}” fits ${titles(fits.length)} ${take ? 'on' : 'that are off'} “${c.title}”. Say more of the name`);
      if (fits.length > 1) {
        const twins = new Set(fits.map((e) => plain(e.title))).size < fits.length;
        const { find: _, ...rest } = step;
        throw new Question({ ...rest, id: c.id, titles: names.slice(i + 1), picked: found.map((e) => e.id) },
          fits.map((e) => ({ id: e.id, title: twins && e.year ? `${e.title} (${e.year})` : e.title, kind: 'title' })));
      }
      const [other] = fits.length ? [] : fitting(name, there);
      const meant = fits[0] ?? (other ? undefined : this.#world.slip(name, from));
      if (meant && !fits.length) task.log.push({ who: 'said', text: `Took “${name}” to mean ${meant.title}` });
      if (meant) found.push(meant);
      else if (other) already.push(other);
      else missing.push(name);
    }
    const these = [...new Map(found.map(({ id, title }) => [id, { id, title }])).values()];
    const lost = missing.length ? `${quoted(missing)} ${missing.length === 1 ? 'is' : 'are'} not ${take ? 'on' : 'among the titles that were taken off'} “${c.title}”` : '';
    if (!these.length) {
      if (lost) throw new Refusal(take ? lost : `${lost}. What a channel starts from is changed with Edit on its page`);
      if (!already.length) throw new Refusal('Say which titles you mean, by name');
      return `${quoted(already.map((e) => e.title))} ${already.length === 1 ? 'is' : 'are'} ${take ? 'off' : 'on'} “${c.title}” already`;
    }
    const both = these.map((e) => e.title);
    if (c.plan) {
      const plan = { ...c.plan, without: take ? [...without(c.plan.without ?? [], these), ...these] : without(c.plan.without ?? [], these) };
      const after = await this.#world.onChannel(plan);
      if (!after.on.length) throw new Refusal(`Nothing would be left on “${c.title}”`);
      Object.assign(c.plan, plan, { total: after.on.length, first: after.on.slice(0, FIRST).map(({ id, title }) => ({ id, title })) });
    } else {
      const [mine, other] = take ? [pending?.off, pending?.back] : [pending?.back, pending?.off];
      const [more, less] = [[...(mine ?? []), ...without(without(these, other), mine)], without(other ?? [], these)];
      this.#amend(task, c, take ? { off: more, back: less } : { back: more, off: less });
    }
    task.lastTitles = these.map((e) => e.id);
    if (lost) task.log.push({ who: 'said', text: lost });
    const seeds = take ? these.filter((e) => starts.includes(e.id)).map((e) => e.title) : [];
    if (seeds.length) task.log.push({ who: 'said', text: `“${c.title}” starts from ${quoted(seeds)}, so it goes on finding titles like that. Edit on its page changes what it starts from` });
    else if (take && !c.plan && now.on.length === these.length) task.log.push({ who: 'said', text: `That is all there is on “${c.title}” now` });
    return take ? `Take ${quoted(both)} off “${c.title}”` : `Put ${quoted(both)} back on “${c.title}”`;
  }

  /** Works out a channel and puts it in the task. One of the same name that was not saved yet makes way. */
  async #channel(task: Task, step: ChannelStep, loose: boolean, signal: AbortSignal): Promise<string> {
    const { plan, notes } = await this.#world.channel(step, loose);
    if (signal.aborted) return '';
    const id = `new:${crypto.randomUUID()}`;
    task.channels = [...(task.channels ?? []).filter((c) => c.done || !same(c.title, plan.title)), { ...plan, id }];
    task.lastChannel = id;
    task.log.push(...notes.map((text) => ({ who: 'said' as const, text })));
    return `Channel “${plan.title}” with ${titles(plan.total)}`;
  }

  /** By the name the step uses. An agent knows its own lists under that name, whatever they are called now. */
  #list(task: Task, draft: Draft, name: string | undefined, agent: Agent | undefined): ListState {
    const own = name === undefined ? undefined : agent?.lists.find((l) => same(l.title, name))?.id;
    const made = name === undefined ? undefined : task.made.find((l) => same(l.title, name))?.id;
    const found = (own && draft.get(own)) || (made && draft.get(made)) || (name === undefined ? (task.last === undefined ? undefined : draft.get(task.last)) : draft.find(name));
    if (!found) throw new Refusal(name === undefined ? 'Say which playlist or collection you mean' : `There is no playlist or collection called “${name}”`);
    return found;
  }

  async #step(task: Task, draft: Draft, step: Step, agent: Agent | undefined): Promise<string> {
    if (step.do === 'create') {
      const kind = step.kind ?? 'playlist';
      const title = step.title?.trim().slice(0, 100) || 'New playlist';
      const own = agent?.lists.find((l) => same(l.title, title));
      if (own && draft.get(own.id)) return this.#step(task, draft, { ...step, do: 'keep', list: title }, agent);
      const entries = step.find || step.titles?.length ? await this.#which(draft, step, kind) : [];
      const list = draft.create(kind, title, entries);
      task.last = list.id;
      delete task.lastChannel;
      task.made.push({ id: list.id, title });
      return `${kind === 'playlist' ? 'Playlist' : 'Collection'} “${title}” with ${titles(list.items.length)}`;
    }
    const unsaved = task.channels?.findLast((c) => !c.done);
    if (step.do === 'rename' && step.list === undefined && task.last === undefined && step.title && unsaved) {
      const was = unsaved.title;
      unsaved.title = step.title.trim().slice(0, 100);
      return `Channel “${was}” becomes “${unsaved.title}”`;
    }
    const list = this.#list(task, draft, step.list, agent);
    task.last = list.id;
    delete task.lastChannel;
    const name = `“${list.title}”`;
    switch (step.do) {
      case 'add': {
        const found = await this.#which(draft, step, list.kind);
        const n = draft.add(list.id, found);
        return n ? `${titles(n)} for ${name}` : `${found.length === 1 ? 'That is' : 'Those are'} already in ${name}`;
      }
      case 'keep': {
        // Finding nothing is more likely a slip than a wish for an empty list.
        const found = await this.#which(draft, step, list.kind);
        draft.keep(list.id, found);
        return `${name} should have ${titles(found.length)}`;
      }
      case 'remove': {
        const gone = await this.#inside(step, list);
        return `${titles(draft.remove(list.id, gone))} out of ${name}`;
      }
      case 'rename': {
        const title = step.title?.trim();
        if (!title) throw new Refusal('Say what the new name should be');
        if (list.title === title) return `${name} keeps its name`;
        draft.rename(list.id, title.slice(0, 100));
        return `${name} becomes “${title}”`;
      }
      case 'delete':
        draft.delete(list.id);
        delete task.last;
        return `Delete ${name}`;
      case 'sort': {
        const by = step.by ?? 'newest';
        // Doing it again every day would shuffle the list every day.
        if (agent && by === 'random') return `${name} keeps its order`;
        draft.order(list.id, this.#world.sort(list.items.map((e) => e.id), by));
        return `${name} in a new order`;
      }
    }
  }

  /** The titles a step means, from the whole library. */
  async #which(draft: Draft, step: Step, kind: ListKind): Promise<Entry[]> {
    if (step.titles?.length) {
      const { entries } = await this.#world.named(step.titles, kind);
      if (!entries.length) throw new Refusal(`Not in your library: ${step.titles.slice(0, 5).join(', ')}`);
      return entries;
    }
    if (!step.find) throw new Refusal('Say which titles you mean');
    const from = ALL_OF.exec(step.find)?.[1];
    const source = from === undefined ? undefined : draft.find(from);
    if (source) return this.#world.suit(source.items, kind);
    const several = step.find.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s*;\s*)/i).filter(Boolean);
    for (const names of several.length > 1 ? [[step.find], several] : [[step.find]]) {
      const { entries, missing } = await this.#world.named(names, kind);
      if (entries.length && !missing.length) return entries;
    }
    const { find, count } = takeCount(step.find);
    const found = await this.#world.find(find, { kind });
    if (!found.entries.length) throw new Refusal(`Nothing in your library fits “${step.find}”`);
    return found.entries.slice(0, count ?? (found.certain ? undefined : CLOSEST));
  }
  /** The titles a step means, from one list. */
  async #inside(step: Step, list: ListState): Promise<string[]> {
    const wanted = step.titles ?? step.find?.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s*;\s*)/i) ?? [];
    if (!wanted.length) throw new Refusal('Say which titles you mean');
    const by = (name: string) => list.items.filter((e) => [e.title, e.series ?? '', `${e.series ?? ''} ${e.title}`].some((t) => t && plain(t) === plain(name)));
    const whole = step.find ? by(step.find) : [];
    if (whole.length) return whole.map((e) => e.id);
    const named = wanted.map(by);
    if (named.every((n) => n.length)) return named.flat().map((e) => e.id);
    if (step.find) {
      const found = await this.#world.find(step.find, { kind: list.kind, within: list.items.map((e) => e.id) });
      if (found.certain && found.entries.length) return found.entries.map((e) => e.id);
      if (!found.certain) throw new Refusal(`It is not clear which titles in “${list.title}” you mean by “${step.find}”. Use their names, or something like a genre, a year or “watched”`);
    }
    throw new Refusal(`“${step.find ?? wanted.join(', ')}” is not in “${list.title}”`);
  }

  async #carryOut(task: Task): Promise<void> {
    // The lists may have changed since the viewer was asked.
    const finished = task.changes.filter((c) => c.done);
    const todo = new Draft(this.#world.lists(), this.#world.rules(), task.changes.filter((c) => !c.done)).changes();
    task.changes = [...finished, ...todo];
    for (const change of todo) {
      const id = await this.#world.apply(change);
      for (const m of task.made) if (m.id === change.id) m.id = id;
      if (task.last === change.id) task.last = id;
      task.changes = task.changes.map((c) => (c === change ? { ...c, id, done: true } : c));
      const agent = this.#desk.agents.find((a) => a.id === task.agent);
      if (agent && !change.deleted) this.#own(agent, id, task.made.find((m) => m.id === id)?.title ?? change.renamedFrom ?? change.title);
      this.#save();
    }
    await this.#carryOutEdits(task);
    for (const plan of task.channels ?? []) {
      if (plan.done) continue;
      const id = await this.#world.makeChannel(plan);
      if (task.lastChannel === plan.id) task.lastChannel = id;
      plan.id = id;
      plan.done = true;
      task.log.push({ who: 'said', text: `“${plan.title}” is on your Channels page` });
      this.#save();
    }
    task.state = 'done';
    this.#noteFor(task, todo.map(describeChange).join('. ') || 'Nothing needed changing');
  }

  async #carryOutEdits(task: Task): Promise<void> {
    const gone: string[] = [];
    try {
      for (const e of task.edits ?? []) {
        if (e.done) continue;
        const was = await this.#world.applyChannel(e);
        e.done = true;
        if (!e.deleted) task.log.push(...describeEdit(e).map((text) => ({ who: 'said' as const, text })));
        else {
          gone.push(e.title);
          if (was !== undefined) e.was = was;
        }
        this.#save();
      }
    } finally {
      if (gone.length) task.log.push({ who: 'said', text: `${quoted(gone)} ${gone.length === 1 ? 'was' : 'were'} deleted` });
    }
  }

  // Agents

  #own(agent: Agent, id: string, title: string): void {
    if (agent.lists.some((l) => l.id === id)) return;
    // One made again takes the place of the one that is gone.
    agent.lists = [...agent.lists.filter((l) => !same(l.title, title)), { id, title }];
  }
  #noteFor(task: Task, note: string): void {
    const agent = this.#desk.agents.find((a) => a.id === task.agent);
    if (agent) agent.note = note;
  }

  /** Makes a job that has been done into one that is done again. */
  addAgent(taskId: string, options: { when: When; auto: boolean; name?: string | undefined }): string {
    const task = this.#task(taskId);
    // Something deleted once must not be deleted again by itself.
    const steps = task.steps.filter((s) => s.do !== 'delete');
    if (task.state !== 'done' || !steps.length) throw new Refusal('Only a finished task that changed something can be repeated');
    const lists = task.changes.filter((c) => !c.deleted).map((c) => ({ id: c.id, title: task.made.find((m) => m.id === c.id)?.title ?? c.renamedFrom ?? c.title }));
    // "It" means nothing without the task, so every step gets the name of its list.
    let name: string | undefined;
    const whole = steps.map((s): Step => {
      name = s.do === 'create' ? s.title : (s.list ?? name ?? lists[0]?.title);
      return s.do === 'create' || name === undefined ? s : { ...s, list: name };
    });
    const agent: Agent = {
      id: crypto.randomUUID(), name: options.name?.trim() || task.changes.at(-1)?.title || task.text.slice(0, 60),
      instruction: task.log.filter((l) => l.who === 'you').map((l) => l.text).join('. '), steps: whole, when: options.when, auto: options.auto,
      enabled: true, lists, lastRun: Date.now(),
    };
    this.#desk.agents.push(agent);
    this.#save();
    return agent.id;
  }
  changeAgent(id: string, change: Partial<Pick<Agent, 'name' | 'when' | 'auto' | 'enabled'>>): void {
    Object.assign(this.#agent(id), change);
    this.#save();
  }
  /** Its lists stay. */
  removeAgent(id: string): void {
    this.#desk.agents = this.#desk.agents.filter((a) => a.id !== id);
    this.#save();
  }
  /** `alone` when nobody asked for it. */
  runAgent(id: string, alone = false): void {
    const agent = this.#agent(id);
    const mine = this.#desk.tasks.filter((t) => t.agent === id);
    if (mine.some((t) => this.#running.has(t.id))) return;
    // A newer answer replaces one the viewer has not looked at.
    this.#desk.tasks = this.#desk.tasks.filter((t) => t.agent !== id || t.state !== 'waiting');
    const task: Task = { id: crypto.randomUUID(), text: agent.instruction, state: 'working', at: Date.now(), agent: id, log: [{ who: 'you', text: agent.instruction }], changes: [], steps: [], made: [] };
    this.#desk.tasks.push(task);
    agent.lastRun = Date.now();
    this.#run(task, async (signal) => {
      const lists = this.#world.lists();
      const gone = agent.lists.find((l) => !lists.some((x) => x.id === l.id));
      if (alone && gone) {
        agent.enabled = false;
        throw new Refusal(`“${gone.title}” was deleted, so this agent was switched off`);
      }
      const draft = new Draft(lists, this.#world.rules());
      const problems = await this.#steps(task, draft, agent.steps, signal, { agent });
      if (signal.aborted) return;
      task.log.push(...problems.map((p) => ({ who: 'problem' as const, text: p })));
      task.changes = draft.changes();
      if (!task.changes.length) {
        task.state = problems.length ? 'failed' : 'done';
        agent.note = problems[0] ?? 'Nothing needed changing';
        // Runs that change nothing leave nothing behind.
        if (alone) this.#desk.tasks = this.#desk.tasks.filter((t) => t !== task);
        else if (!problems.length) task.log.push({ who: 'said', text: 'Nothing needed changing' });
      } else if (agent.auto && !problems.length && this.#harmless(agent, task.changes)) {
        task.state = 'applying';
        await this.#carryOut(task);
      } else {
        task.state = 'waiting';
        agent.note = 'Has changes for you to look at';
      }
    });
  }
  /** Only lists the viewer has let it change, and nothing that cannot be put back. */
  #harmless(agent: Agent, changes: readonly ListChange[]): boolean {
    return changes.every((c) => !c.created && !c.deleted && c.renamedFrom === undefined && agent.lists.some((l) => l.id === c.id));
  }
  /** Runs what is due. Call now and then, and with `library` when titles came or went. */
  tick({ library = false }: { library?: boolean } = {}): void {
    if (!this.#world.ready()) return;
    const now = Date.now();
    for (const a of this.#desk.agents) {
      const since = now - (a.lastRun ?? 0);
      if (a.enabled && ((a.when === 'daily' && since >= DAY) || (a.when === 'library' && library && since >= SOON))) this.runAgent(a.id, true);
    }
  }
}
