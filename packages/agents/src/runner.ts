import type { AiProvider } from '@jellymind/ai';
import { Draft, plain, Refusal, same, type Rules } from './draft.ts';
import { planSteps } from './planner.ts';
import { makesChannel, readSteps, takeCount } from './steps.ts';
import type { Agent, ChannelPlan, ChannelStep, Desk, Entry, Job, ListChange, ListKind, ListState, SortBy, Step, Task, When } from './types.ts';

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
const CHANNEL_HELP = 'Say what the channel should play. Try “make a channel like” and the name of a show you have, “make a 90s comedy channel”, or “make a channel called Popcorn with” and a few titles.';

/** "Everything in …", for copying a list. */
const ALL_OF = /^(?:everything|all|all of it|(?:all )?(?:the )?(?:movies|films|shows|titles|contents))(?: that(?: i|['’])s)? (?:in|from|on|of) (.+)$/i;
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

/** Something is left for the viewer to save. */
const open = (t: Task): boolean => t.changes.some((c) => !c.done) || (t.channels ?? []).some((c) => !c.done);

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
    if (task.state === 'done' || task.state === 'discarded') [task.changes, task.channels] = [[], []];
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
    let steps = readSteps(text, (name) => draft.find(name) !== undefined, task.last !== undefined && draft.get(task.last) !== undefined);
    let problems: string[] = [];
    // The plain reading first. It is quick, and the same every time.
    if (steps) problems = await this.#steps(task, draft, steps, signal, { loose: !llm });
    else if (!llm) throw new Refusal(makesChannel(text) ? CHANNEL_HELP : HELP);
    const channels = steps?.filter((s) => s.do === 'channel') ?? [];
    const offer = llm && (problems.length || !steps) && /\b(?:channel|station)\b/i.test(text) ? await this.#world.offer(text) : undefined;
    let said = false;
    for (let round = 0; (problems.length || !steps) && round < ROUNDS; round++) {
      if (!llm) break;
      const plan = await planSteps(llm, {
        lists: draft.all(), last: task.last === undefined ? undefined : draft.get(task.last), log: task.log.slice(0, -1), request: text, problems, offer,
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
      problems = await this.#steps(task, draft, plan.steps, signal, { loose: true });
      if (signal.aborted) return;
    }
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
  async #steps(task: Task, draft: Draft, steps: readonly Job[], signal: AbortSignal, { agent, loose = false }: { agent?: Agent; loose?: boolean } = {}): Promise<string[]> {
    const problems: string[] = [];
    for (const step of steps) {
      if (signal.aborted) break;
      try {
        const line = step.do === 'channel' ? await this.#channel(task, step, loose, signal) : await this.#step(task, draft, step, agent);
        if (signal.aborted) break;
        task.log.push({ who: 'step', text: line });
        if (!agent && step.do !== 'channel') task.steps.push(step);
      } catch (e) {
        problems.push(this.#explain(e));
        // Later steps would work on the wrong list.
        if (step.do === 'create' || step.do === 'channel') break;
      }
      this.#world.changed();
    }
    return problems;
  }

  /** Works out a channel and puts it in the task. One of the same name that was not saved yet makes way. */
  async #channel(task: Task, step: ChannelStep, loose: boolean, signal: AbortSignal): Promise<string> {
    const { plan, notes } = await this.#world.channel(step, loose);
    if (signal.aborted) return '';
    task.channels = [...(task.channels ?? []).filter((c) => c.done || !same(c.title, plan.title)), { ...plan, id: `new:${crypto.randomUUID()}` }];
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
    for (const plan of task.channels ?? []) {
      if (plan.done) continue;
      plan.id = await this.#world.makeChannel(plan);
      plan.done = true;
      task.log.push({ who: 'said', text: `“${plan.title}” is on your Channels page` });
      this.#save();
    }
    task.state = 'done';
    this.#noteFor(task, todo.map(describeChange).join('. ') || 'Nothing needed changing');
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
