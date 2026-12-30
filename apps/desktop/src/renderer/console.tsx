import { useEffect, useMemo, useRef, useState } from 'react';
import { ago, genreList, type ListCard } from '@jellymind/app-logic';
import type { Agent, ChannelChange, ChannelPlan, Desk, Entry, ListChange, Task, TaskState, When } from '@jellymind/agents/types';
import { announce } from './announce.tsx';
import { api, message } from './bridge.ts';
import { Art } from './cards.tsx';
import { wordsFor } from './channels.tsx';
import { Icon } from './icons.tsx';
import { titlesOf } from './pages.tsx';
import { keptIn, useStore } from './store.tsx';

const STATES: Record<TaskState, string> = {
  working: 'Working', waiting: 'Waiting for you', applying: 'Saving', done: 'Done', failed: 'Could not be done', stopped: 'Stopped', discarded: 'Discarded',
};
const WHEN: [When, string][] = [['daily', 'Every day'], ['library', 'When titles are added'], ['manual', 'Only when I run it']];
const SHOWN = 12;

function Titles({ entries, gone = false }: { entries: Entry[]; gone?: boolean }) {
  const { library } = useStore();
  const [all, setAll] = useState(false);
  const cards = useMemo(() => new Map(library.titles.map((c) => [c.id, c])), [library]);
  const shown = all ? entries : entries.slice(0, SHOWN);
  return (
    <ul className={`entries${gone ? ' gone' : ''}`}>
      {shown.map((e) => {
        const card = cards.get(e.id);
        return (
          <li key={e.id}>
            <span className="entry-art"><Art src={card?.poster} width={300} label="" /></span>
            <span><strong>{e.title}</strong><span className="meta">{e.series ?? card?.year ?? ''}</span></span>
          </li>
        );
      })}
      {entries.length > shown.length && <li><button type="button" className="text-button" onClick={() => setAll(true)}>Show all {entries.length}</button></li>}
    </ul>
  );
}

function Change({ change }: { change: ListChange }) {
  const { go, list, library } = useStore();
  const { kind, title } = change;
  const what = change.deleted ? `Delete the ${kind}` : change.created ? `New ${kind}` : kind === 'playlist' ? 'Playlist' : 'Collection';
  const there = change.done && !change.deleted && list(change.id);
  return (
    <section className="change" aria-label={`${what} ${title}`}>
      <p className="meta">{what}{change.local ? `, ${keptIn(library)}` : ', on your Jellyfin server'}</p>
      <div className="change-head"><h4>{title}</h4>{there && <button type="button" className="text-button" aria-label={`Open ${title}`} onClick={() => go({ name: 'list', id: change.id })}>Open</button>}</div>
      {change.renamedFrom !== undefined && <p>Renamed from “{change.renamedFrom}”</p>}
      {change.created && !change.added.length && <p className="meta">Empty for now</p>}
      {change.added.length > 0 && <>{!change.created && <h5>Added {change.added.length}</h5>}<Titles entries={change.added} /></>}
      {change.removed.length > 0 && <><h5>Taken out {change.removed.length}</h5><Titles entries={change.removed} gone /></>}
      {change.order && <p>In a new order</p>}
    </section>
  );
}

function NewChannel({ plan }: { plan: ChannelPlan }) {
  const { go, library } = useStore();
  const { title, seeds, rules, total, first } = plan;
  const names = seeds.map((s) => s.title).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return (
    <section className="change" aria-label={`New channel ${title}`}>
      <p className="meta">New channel, {keptIn(library)}</p>
      <div className="change-head"><h4>{title}</h4>{plan.done && <button type="button" className="text-button" aria-label={`Open the channel ${title}`} onClick={() => go({ name: 'channel', id: plan.id })}>Open the channel</button>}</div>
      {seeds.length > 0 && <p>Starts from {names}{plan.alike && `, and fills itself with titles like ${seeds.length === 1 ? 'it' : 'them'}`}</p>}
      {rules && <p>{wordsFor(rules)}</p>}
      {plan.unwatched && <p>Only what you have not watched</p>}
      <h5>{titlesOf(total)} on it now{total > first.length && `, such as these ${first.length}`}</h5>
      <Titles entries={first} />
    </section>
  );
}

/** Channels that get another name, one by one, and those that go, together. */
function ChannelChanges({ edits, undo }: { edits: ChannelChange[]; undo(): void }) {
  const { go, library } = useStore();
  const gone = edits.filter((e) => e.deleted);
  const [first] = gone;
  const where = (all: ChannelChange[]) => (all.every((e) => e.shared) ? 'for everyone on your JellyMind server' : `kept ${keptIn(library)}`);
  const what = gone.length > 1 ? `Delete ${gone.length} channels` : 'Delete the channel';
  return (
    <>
      {edits.filter((e) => !e.deleted).map((e) => (
        <section className="change" key={e.id} aria-label={`Channel ${e.title}`}>
          <p className="meta">Channel, {where([e])}</p>
          <div className="change-head"><h4>{e.title}</h4>{e.done && <button type="button" className="text-button" aria-label={`Open the channel ${e.title}`} onClick={() => go({ name: 'channel', id: e.id })}>Open the channel</button>}</div>
          <p>Renamed from “{e.renamedFrom}”</p>
        </section>
      ))}
      {first && (
        <section className="change" aria-label={gone.length > 1 ? what : `${what} ${first.title}`}>
          <p className="meta">{what}, {where(gone)}</p>
          {gone.map((e) => <div className="change-head" key={e.id}><h4>{e.title}</h4>{e.undone && <span className="meta">Brought back</span>}</div>)}
          {gone.some((e) => e.done && !e.undone && e.was !== undefined) && <p><button type="button" className="text-button" aria-label={`Undo: ${what} ${gone.map((e) => e.title).join(', ')}`} onClick={undo}>Undo</button></p>}
        </section>
      )}
    </>
  );
}

function Repeat({ task, close }: { task: Task; close(): void }) {
  const { toast } = useStore();
  const [when, setWhen] = useState<When>('daily');
  const [auto, setAuto] = useState(false);
  return (
    <form className="repeat" onSubmit={(e) => {
      e.preventDefault();
      api.addAgent(task.id, { when, auto }).then(() => {
        toast('Agent added');
        close();
      }, (x: unknown) => toast(message(x)));
    }}>
      <label>Run<select className="pill" value={when} onChange={(e) => setWhen(e.target.value as When)}>{WHEN.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
      <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /><span>Save changes to its own lists without asking</span></label>
      <p className="buttons"><button type="submit" className="primary">Add agent</button><button type="button" className="secondary" onClick={close}>Cancel</button></p>
    </form>
  );
}

function TaskCard({ task, agent }: { task: Task; agent: Agent | undefined }) {
  const { toast } = useStore();
  const [more, setMore] = useState('');
  const [repeating, setRepeating] = useState(false);
  const act = (work: Promise<unknown>) => void work.catch((e: unknown) => toast(message(e)));
  const { state } = task;
  const busy = state === 'working' || state === 'applying';
  const repeatable = state === 'done' && !task.agent && task.changes.length > 0 && task.steps.some((s) => s.do !== 'delete');
  return (
    <article className="panel task" aria-label={task.text}>
      <header>
        <div>
          {agent && <p className="meta">Agent: {agent.name}</p>}
          <h3>{task.text}</h3>
        </div>
        <span className="spacer" />
        <span className={`pill tag state ${state}`} role="status" aria-live="off">{busy && <span className="spinner small" />}{STATES[state]}</span>
        {!busy && <button type="button" className="icon-button" aria-label={`Remove from history: ${task.text}`} onClick={() => act(api.removeTask(task.id))}><span className="tip" title="Remove from history"><Icon name="close" size={16} /></span></button>}
      </header>
      <ul className="log">
        {task.log.slice(1).map((l, i) => <li key={i} className={l.who}>{l.who === 'you' ? <strong>{l.text}</strong> : l.text}</li>)}
      </ul>
      {state !== 'discarded' && task.changes.map((c) => <Change key={c.id} change={c} />)}
      {state !== 'discarded' && task.channels?.map((c) => <NewChannel key={c.id} plan={c} />)}
      {state !== 'discarded' && !!task.edits?.length && <ChannelChanges edits={task.edits} undo={() => act(api.undoTask(task.id))} />}
      {state === 'waiting' && (
        <p className="buttons">
          <button type="button" className="primary" onClick={() => act(api.approveTask(task.id))}><Icon name="check" size={18} />Save changes</button>
          <button type="button" className="secondary" onClick={() => act(api.discardTask(task.id))}>Discard</button>
        </p>
      )}
      {state === 'working' && <p className="buttons"><button type="button" className="secondary" onClick={() => act(api.stopTask(task.id))}>Stop</button></p>}
      {repeating ? <Repeat task={task} close={() => setRepeating(false)} /> : repeatable && <p><button type="button" className="text-button" onClick={() => setRepeating(true)}>Keep doing this</button></p>}
      {!busy && !task.agent && state !== 'discarded' && (
        <form className="reply" onSubmit={(e) => {
          e.preventDefault();
          if (!more.trim()) return;
          act(api.replyTask(task.id, more));
          setMore('');
        }}>
          <input value={more} onChange={(e) => setMore(e.target.value)} aria-label="Change this task" placeholder={state === 'waiting' ? 'Change something: drop a title, call it something else…' : 'Go on from here…'} spellCheck={false} />
        </form>
      )}
    </article>
  );
}

function AgentCard({ agent }: { agent: Agent }) {
  const { toast } = useStore();
  const act = (work: Promise<unknown>) => void work.catch((e: unknown) => toast(message(e)));
  return (
    <article className="panel agent" aria-label={agent.name}>
      <label className="switch">
        <input type="checkbox" role="switch" checked={agent.enabled} onChange={(e) => act(api.changeAgent(agent.id, { enabled: e.target.checked }))} />
        <span><strong>{agent.name}</strong><span className="meta">{agent.instruction}</span></span>
      </label>
      <p className="meta">{[agent.lastRun ? `Last run ${ago(new Date(agent.lastRun).toISOString(), Date.now())}` : '', agent.note ?? ''].filter(Boolean).join('. ')}</p>
      <div className="filters">
        <select className="pill" aria-label={`When ${agent.name} runs`} value={agent.when} onChange={(e) => act(api.changeAgent(agent.id, { when: e.target.value as When }))}>
          {WHEN.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={agent.auto} onChange={(e) => act(api.changeAgent(agent.id, { auto: e.target.checked }))} /><span>Save without asking</span></label>
      </div>
      <p className="buttons">
        <button type="button" className="secondary" aria-label={`Run now: ${agent.name}`} onClick={() => act(api.runAgent(agent.id))}>Run now</button>
        <button type="button" className="secondary" aria-label={`Remove: ${agent.name}`} onClick={() => act(api.removeAgent(agent.id).then(() => toast(`${agent.name} removed. Its lists stay`)))}>Remove</button>
      </p>
    </article>
  );
}

/** Things to try that fit this library, or the list the viewer came from. */
function examples(genres: string[], list: ListCard | undefined): string[] {
  const [first = 'Comedy', second = 'Thriller'] = genres;
  if (list) {
    return [
      `Add 5 unwatched ${first.toLowerCase()} movies to ${list.title}`, `Remove watched titles from ${list.title}`,
      ...(list.kind === 'playlist' || list.local ? [`Sort ${list.title} by rating`, `Rename ${list.title} to `, `Delete ${list.title}`] : []),
    ];
  }
  return [
    `Create a playlist called Tonight with 5 unwatched ${first.toLowerCase()} movies under 2 hours`, `Make a collection of the best ${second.toLowerCase()} movies`,
    'Create a playlist called Slow evenings with quiet stories by the sea', `Make a ${first.toLowerCase()} channel`,
  ];
}

export function Console({ about, said }: { about?: string | undefined; said: { text: string } | undefined }) {
  const { library, status, list, toast } = useStore();
  const [desk, setDesk] = useState<Desk>();
  const [text, setText] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const off = api.onDesk(setDesk);
    api.desk().then(setDesk, (e: unknown) => toast(message(e)));
    box.current?.focus();
    return off;
  }, [toast]);
  // A state alone would not say which task it is of.
  const states = useRef<ReadonlyMap<string, TaskState>>(undefined);
  useEffect(() => {
    if (!desk) return;
    const known = states.current;
    states.current = new Map(desk.tasks.map((t) => [t.id, t.state]));
    const news = known ? desk.tasks.filter((t) => t.state !== known.get(t.id) && t.state !== 'applying') : [];
    announce(news.map((t) => `${STATES[t.state]}: ${t.text}`).join('. '));
  }, [desk]);
  const start = (words: string) => {
    if (!words.trim()) return;
    setText('');
    api.startTask(words).catch((e: unknown) => toast(message(e)));
  };
  // Only what is said while this page is open.
  const heard = useRef(said);
  useEffect(() => {
    if (said && said !== heard.current) start(said.text);
    heard.current = said;
  }, [said]);
  const tries = useMemo(() => examples(genreList(library.titles).map((g) => g.name), about === undefined ? undefined : list(about)), [library, about, list]);
  const agents = desk?.agents ?? [];
  const agent = (id: string | undefined) => agents.find((a) => a.id === id);
  return (
    <main className="page console">
      <header className="heading">
        <div>
          <h1>Console</h1>
          <p className="meta">Make and look after playlists and collections, and make, rename and delete channels. Nothing is changed until you save it{status.readOnly ? `, and in read-only mode lists are kept ${keptIn(library)}` : ''}.</p>
        </div>
      </header>
      <form className="follow-up ask" onSubmit={(e) => {
        e.preventDefault();
        start(text);
      }}>
        <Icon name="spark" size={18} />
        <input ref={box} value={text} onChange={(e) => setText(e.target.value)} aria-label="What should be done" placeholder="Create a playlist or a channel, add to a list, tidy one up…" spellCheck={false} />
        <button type="submit" className="text-button" disabled={!text.trim()}>Start</button>
      </form>
      <p className="chips tries">
        {tries.map((t) => <button type="button" className="pill" key={t} onClick={() => {
          setText(t);
          box.current?.focus();
        }}>{t.trim()}</button>)}
      </p>
      <div className="desk">
        <section aria-label="Tasks">
          <h2>Tasks</h2>
          {desk?.tasks.length ? desk.tasks.map((t) => <TaskCard key={t.id} task={t} agent={agent(t.agent)} />) : <p className="empty">Nothing yet. Say what you want, or start from one of the examples.</p>}
        </section>
        <section aria-label="Agents">
          <h2>Agents</h2>
          <p className="meta">A finished task can become an agent, which does it again by itself while JellyMind is open.</p>
          {agents.map((a) => <AgentCard key={a.id} agent={a} />)}
        </section>
      </div>
    </main>
  );
}
