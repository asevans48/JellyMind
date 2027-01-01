import { useEffect, useMemo, useRef, useState } from 'react';
import { channelFor, channelTitles, episodeCode, facetsOf, facts, filterCards, guideCells, leavesOut, newSeed, nothingOn, progress, runtime, scheduleOf, search, sortCards, span, timeOf, titleOf, whyFits, type Card, type Channel, type ChannelDraft, type ChannelRules, type Reach } from '@jellymind/app-logic';
import type { ChannelCard, ChannelPage as Page, ChannelSearch } from '@jellymind/viewer';
import { api, message } from './bridge.ts';
import { Bar, Collage, Grid, IconButton, Spark, TitleCard } from './cards.tsx';
import { Icon } from './icons.tsx';
import { decadeLabel, EpisodeRow, FilterGroup, Heading, KINDS, Option, RangeGroups, ratingLabel, runtimeLabel, Segmented, titlesOf, toggled, type Kind } from './pages.tsx';
import { keptIn, useStore } from './store.tsx';

const kindOf = (c: ChannelCard) => (c.automatic ? 'Made for you' : c.channel.rules ? 'From rules' : c.channel.alike ? 'Fills itself' : 'Only chosen titles');
/** Plays a channel from one of its entries on. */
function usePlay() {
  const { play } = useStore();
  return ({ channel, lineup }: Page, from = 0) => {
    const [head, ...rest] = lineup.slice(from);
    if (head) play({ id: head.id, channel: { id: channel.id, round: head.round, next: rest.map(({ id, round }) => ({ id, round })) } });
  };
}
/** The time, by the minute. A new `on` asks again at once. */
function useNow(on: unknown): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function ChannelTile({ card }: { card: ChannelCard }) {
  const { go } = useStore();
  return (
    <button type="button" className="tile" onClick={() => go({ name: 'channel', id: card.channel.id })}>
      <Collage art={card.art} />
      {!card.automatic && <span className="pill tag">{card.shared ? 'Shared' : kindOf(card)}</span>}
      <span className="tile-text"><strong>{card.automatic && <Spark />}{card.channel.title}</strong><span className="meta">{titlesOf(card.count)}</span></span>
    </button>
  );
}

/** Entries of a channel in the guide: what is on, and the next few. Fewer where there is no room. */
const CARDS = 5;
/** The narrowest a card gets, in pixels. Its times fit on one line. */
const NARROWEST = 220;
/** How many cards fit in what is left beside the names. */
function useRoom() {
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(CARDS);
  useEffect(() => {
    const line = ref.current;
    if (!line) return;
    const seen = new ResizeObserver(() => setRoom(Math.max(1, Math.min(CARDS, Math.floor(line.clientWidth / NARROWEST)))));
    seen.observe(line);
    return () => seen.disconnect();
  }, []);
  return { ref, room };
}

/** Takes a title off a channel, with Undo. `again` once what is on the channel has changed. */
function useTakeOff(again: () => void) {
  const { toast } = useStore();
  return ({ id, title }: Channel, item: string, name: string) => {
    // As it is now, since others may have been taken off meanwhile.
    const change = async (without: (now: string[]) => string[]) => {
      const now = (await api.channel(id, { entries: 1 }))?.channel;
      if (!now) throw new Error('That channel is not there any more');
      await api.saveChannel({ ...now, without: without(now.without ?? []) });
      again();
    };
    const failed = (e: unknown) => toast(message(e));
    change((now) => [...new Set([...now, item])]).then(() => {
      toast(`${name} will not be on ${title}`, () => void change((now) => now.filter((x) => x !== item)).catch(failed));
    }, failed);
  };
}

function GuideRow({ card, page, now, room, fit, again }: { card: ChannelCard; page: Page | undefined; now: number; room: number; fit: ChannelSearch['fits'][number] | undefined; again(): void }) {
  const { go } = useStore();
  const start = usePlay();
  const takeOff = useTakeOff(again);
  const { channel } = card;
  return (
    <div role="row" aria-label={channel.title} className={card.current ? 'guide-row current' : 'guide-row'}>
      <div role="rowheader" className="guide-name">
        <button type="button" aria-label={`Open ${channel.title}`} onClick={() => go({ name: 'channel', id: channel.id })}>
          <strong>{card.automatic && <Spark />}{channel.title}</strong>
          <span className="meta">{card.current ? (page?.lineup[0]?.position ? 'Watching' : 'Watched last') : titlesOf(card.count)}{card.shared && ' · Shared'}</span>
          {leavesOut(channel) && <span className="meta">{leavesOut(channel)}</span>}
        </button>
      </div>
      <div role="presentation" className="guide-line">
        {fit && <p className="meta why" role="gridcell" aria-colspan={room}>{whyFits(fit)}</p>}
        {!page && <p className="meta" role="gridcell">Loading…</p>}
        {page && !page.lineup.length && <p className="meta" role="gridcell">{nothingOn(page)}</p>}
        {page && guideCells(page.lineup, now).slice(0, room).map(({ entry: e, when, name, more, part }, i) => (
          <div role="gridcell" key={`${e.round}-${e.id}`} className="guide-cell">
            <button type="button" className={i ? 'block' : 'block on'} aria-label={`${i ? '' : 'On now: '}${facts(name, more)}, ${when}${part ? `, ${part.left} left` : ''}`} onClick={() => start(page, i)}>
              <span className="when">{when}</span>
              <strong title={name}>{name}</strong>
              <span className="meta" title={more}>{more}</span>
              {i === 0 && <span className="meta foot"><span className="on-now">On now</span>{part && `${part.seen} in · ${part.left} left`}</span>}
              {i === 0 && <Bar value={progress(e)} />}
            </button>
            {!card.automatic && !card.locked && <IconButton icon="close" label={`Take off this channel: ${facts(name, more)}, ${when}`} onClick={() => takeOff(page.channel, titleOf(e), name)} />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** What was typed in the guide, for the way back from a channel. */
let typed = '';
/** Finds channels by what is on them. What was found stays until the next answer is there. */
function useFound(all: ChannelCard[], text: string): (ChannelSearch & { text: string }) | undefined {
  const { toast } = useStore();
  const [found, setFound] = useState<ChannelSearch & { text: string }>();
  const words = text.trim();
  useEffect(() => {
    if (!words) return setFound(undefined);
    let current = true;
    const timer = setTimeout(() => {
      api.findChannels(words).then((f) => current && setFound({ ...f, text: words }), (e: unknown) => current && toast(message(e)));
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [words, all, toast]);
  return words ? found : undefined;
}

/** What each channel plays now and next, side by side like the page of a TV guide. */
function Guide({ all, again }: { all: ChannelCard[]; again(): void }) {
  const { go, toast } = useStore();
  const [pages, setPages] = useState<ReadonlyMap<string, Page>>(new Map());
  const [text, setText] = useState(typed);
  const found = useFound(all, text);
  const { ref, room } = useRoom();
  const now = useNow(all);
  // One row after the other, from the top. What was there stays until its row is read again.
  useEffect(() => {
    let current = true;
    void (async () => {
      for (const { channel: { id } } of all) {
        const page = await api.channel(id, { entries: CARDS });
        if (!current) return;
        if (page) setPages((p) => new Map(p).set(id, page));
      }
    })().catch((e: unknown) => current && toast(message(e)));
    return () => {
      current = false;
    };
  }, [all, toast]);
  const type = (words: string) => setText((typed = words));
  const rows = found ? found.fits.flatMap((fit) => all.filter((c) => c.channel.id === fit.id).map((card) => ({ card, fit }))) : all.map((card) => ({ card, fit: undefined }));
  return (
    <>
      <div className="filters">
        <label className="field find meaning"><Icon name="spark" size={16} />
          <input type="text" aria-label="Find a channel" placeholder="Find a channel by name or by what is on it" maxLength={200} value={text} spellCheck={false}
            onChange={(e) => type(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && type('')} />
          {text && <button type="button" aria-label="Clear" onClick={() => type('')}><Icon name="close" size={16} /></button>}
        </label>
        <p className="meta" role="status">{found ? (rows.length ? `${rows.length} ${rows.length === 1 ? 'channel fits' : 'channels fit'}, best first` : '') : 'Times count from now. A channel waits for you, and moves on only when you watch it.'}</p>
      </div>
      <div className="guide" role="grid" aria-label="Guide" hidden={!rows.length} style={{ '--room': room } as React.CSSProperties}>
        <div role="row" className="guide-row times">
          <div role="columnheader" className="guide-name meta">Channel</div>
          <div role="presentation" className="guide-line" ref={ref}>
            <span role="columnheader" className="guide-cell now">Now<span className="meta">{timeOf(now)}</span></span>
            {room > 1 && <span role="columnheader" className="guide-cell">Next</span>}
            {room > 2 && <span role="columnheader" className="guide-cell rest" aria-colspan={room - 2}>Later</span>}
          </div>
        </div>
        {rows.map(({ card, fit }) => <GuideRow key={card.channel.id} card={card} page={pages.get(card.channel.id)} now={now} room={room} fit={fit} again={again} />)}
      </div>
      {found && !rows.length && (
        <div className="empty">
          <p>No channel fits “{found.text}”.</p>
          {found.seeds.length > 0 && (
            <button type="button" className="secondary" onClick={() => go({ name: 'edit-channel', draft: channelFor(found.text, found.seeds) })}><Icon name="plus" size={18} />Make a channel from this</button>
          )}
        </div>
      )}
    </>
  );
}

/** What was chosen last, until the app closes. */
let chosen: 'guide' | 'channels' | undefined;
export function Channels() {
  const { library, parts, go, toast } = useStore();
  const [all, setAll] = useState<ChannelCard[]>();
  const [view, setView] = useState(chosen);
  const [changed, setChanged] = useState(0);
  // Similar titles get better once the library has been learned, which is when `parts` arrive.
  useEffect(() => {
    let current = true;
    api.channels().then((c) => current && setAll(c), (e: unknown) => toast(message(e)));
    return () => {
      current = false;
    };
  }, [library, parts, changed, toast]);
  const begin = (what: { items: string[]; alike: true } | { rules: ChannelRules }) => go({ name: 'edit-channel', draft: { title: '', seed: newSeed(), ...what } });
  const automatic = all?.filter((c) => c.automatic) ?? [];
  const own = all?.filter((c) => !c.automatic && !c.shared) ?? [];
  const shared = all?.filter((c) => c.shared) ?? [];
  const shown = all?.length ? (view ?? 'guide') : 'channels';
  return (
    <main className="page">
      <Heading title="Channels" sub="They start from what you choose, fill themselves with titles like it, and never end">
        <button type="button" className="secondary" onClick={() => begin({ items: [], alike: true })}><Icon name="plus" size={18} />New channel from shows</button>
        <button type="button" className="secondary" onClick={() => begin({ rules: { anyGenre: true } })}><Icon name="plus" size={18} />New channel from rules</button>
      </Heading>
      {!!all?.length && (
        <div className="filters"><Segmented<'guide' | 'channels'> label="View" options={[['guide', 'Guide'], ['channels', 'Channels']]} value={shown} onChange={(v) => setView((chosen = v))} /></div>
      )}
      {shown === 'guide' && all ? <Guide all={all} again={() => setChanged((n) => n + 1)} /> : (
        <>
          {automatic.length > 0 && (
            <section aria-label="For you"><h2>For you</h2><p className="meta count">From what you are watching. They change as you watch.</p><div className="tiles">{automatic.map((c) => <ChannelTile key={c.channel.id} card={c} />)}</div></section>
          )}
          <section className={automatic.length ? 'band' : ''} aria-label="Your channels">
            <h2>Your channels</h2><p className="meta count">Kept {keptIn(library)}{library.kept === 'server' && '. Only you see them'}</p>
            {!all ? <p className="meta" role="status">Loading…</p>
              : own.length ? <div className="tiles">{own.map((c) => <ChannelTile key={c.channel.id} card={c} />)}</div>
              : <p className="empty">You have no channels yet. Choose a show or movie to start from, or set rules, and the channel fills itself.</p>}
          </section>
          {shared.length > 0 && (
            <section className="band" aria-label="Shared channels"><h2>Shared channels</h2><p className="meta count">For everyone on your JellyMind server. You have your own place on each.</p><div className="tiles">{shared.map((c) => <ChannelTile key={c.channel.id} card={c} />)}</div></section>
          )}
        </>
      )}
    </main>
  );
}

/** The rules in words. */
export function wordsFor({ type, genres = [], anyGenre, decades = [], ratings = [], runtimes = [] }: ChannelRules): string {
  return facts(
    type === 'Movie' ? 'Movies' : type === 'Series' ? 'Shows' : 'Movies and shows', genres.join(anyGenre ? ' or ' : ' and '), decades.map(decadeLabel).join(' or '),
    ratings.length > 0 && `Rating ${ratings.map(ratingLabel).join(' or ')}`, runtimes.map(runtimeLabel).join(' or '),
  );
}
/** The first few by name. */
function startsFrom(items: readonly string[], titles: readonly Card[]): string {
  const names = titles.flatMap((c) => (items.includes(c.id) ? [c.title] : []));
  return names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

/** Titles listed on the page of a channel, before the viewer asks for all. */
const LISTED = 40;
/** Every title on a channel. On one of the viewer's own, pressing a title takes it off. */
function OnIt({ titles, off }: { titles: Page['titles']; off: ((id: string, title: string) => void) | undefined }) {
  const { go } = useStore();
  const [all, setAll] = useState(false);
  return (
    <section className="band" aria-label="On this channel">
      <h2>On this channel</h2>
      <p className="meta count">{titlesOf(titles.length)}{off && '. The cross takes one off. Edit can put it back'}</p>
      <div className="chips">
        {(all ? titles : titles.slice(0, LISTED)).map((c) => (
          <span className="pill on-it" key={c.id}>
            <button type="button" onClick={() => go({ name: 'title', id: c.id })}>{c.title}</button>
            {off && <button type="button" aria-label={`Not on this channel: ${c.title}`} title="Not on this channel" onClick={() => off(c.id, c.title)}><Icon name="close" size={13} /></button>}
          </span>
        ))}
        {!all && titles.length > LISTED && <button type="button" className="text-button" onClick={() => setAll(true)}>Show all {titles.length}</button>}
      </div>
    </section>
  );
}

/** A new name and nothing else, in the place of the old one. */
function NewName({ name, save, close }: { name: string; save(name: string): void; close(): void }) {
  const [title, setTitle] = useState(name);
  const ready = !!title.trim();
  return (
    <form className="new-name" onSubmit={(e) => {
      e.preventDefault();
      if (!ready) return;
      if (title.trim() === name) close();
      else save(title.trim());
    }}>
      <input type="text" className="field" aria-label="New name" maxLength={100} autoFocus value={title} spellCheck={false} onFocus={(e) => e.target.select()}
        onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          close();
        }} />
      <button type="submit" className="primary" disabled={!ready}>Save name</button>
      <button type="button" className="secondary" onClick={close}>Cancel</button>
    </form>
  );
}

/** Entries on the page of a channel. */
const UP_NEXT = 6;
export function ChannelPage({ id }: { id: string }) {
  const { library, parts, back, go, toast } = useStore();
  const start = usePlay();
  /** Null once it is known to be gone. */
  const [page, setPage] = useState<Page | null>();
  const [changed, setChanged] = useState(0);
  const takeOff = useTakeOff(() => setChanged((n) => n + 1));
  const [naming, setNaming] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  const named = useRef(false);
  useEffect(() => {
    // Back to where the name was asked for.
    if (named.current && !naming) rename.current?.focus();
    named.current = naming;
  }, [naming]);
  const now = useNow(page);
  useEffect(() => {
    let current = true;
    // One more, to know whether anything follows.
    api.channel(id, { entries: UP_NEXT + 1 }).then((p) => current && setPage(p ?? null), (e: unknown) => toast(message(e)));
    return () => {
      current = false;
    };
  }, [id, library, parts, changed, toast]);
  if (page === null) return <main className="page"><Heading title="This channel is gone" back={back} /></main>;
  if (!page) return <main className="page"><Heading back={back} /><p className="meta" role="status">Loading…</p></main>;
  const { channel, lineup } = page;
  const save = (draft: ChannelDraft, then: (id: string) => void) => void api.saveChannel(draft).then(then, (e: unknown) => toast(message(e)));
  const remove = async (c: Channel) => {
    try {
      await api.removeChannel(c.id);
    } catch (e) {
      return toast(message(e));
    }
    back();
    toast(`${c.title} deleted`, () => save(c, () => go({ name: 'channel', id: c.id })));
  };
  return (
    <main className="page">
      <Heading back={back} />
      <header className="list-head">
        <Collage art={page.art} />
        <div>
          <p className="meta">{page.automatic && <Spark />}{facts(page.shared && 'Shared', kindOf(page))}</p>
          {naming && <h1 className="unseen">{channel.title}</h1>}
          {naming ? <NewName name={channel.title} close={() => setNaming(false)} save={(title) => save({ ...channel, title }, () => {
            setNaming(false);
            setChanged((n) => n + 1);
          })} /> : <h1>{channel.title}</h1>}
          <p className="meta">{facts(titlesOf(page.count), channel.unwatched && 'Only what you have not watched')}</p>
          {channel.rules && <p className="meta">{facts(wordsFor(channel.rules), leavesOut(channel))}</p>}
          {channel.rules || !leavesOut(channel) ? null : <p className="meta">{leavesOut(channel)}</p>}
          {channel.alike && !page.automatic && <p className="meta">Starts from {startsFrom(channel.items, library.titles)}, and fills itself with titles like {channel.items.length === 1 ? 'it' : 'them'}</p>}
          <div className="actions">
            <button type="button" className="primary" disabled={!lineup.length} onClick={() => start(page)}><Icon name="play" fill size={18} />Play</button>
            {page.automatic ? (
              <button type="button" className="secondary" onClick={() => save({ ...channel, id: undefined }, (kept) => {
                go({ name: 'channel', id: kept }, true);
                toast(`${channel.title} added to your channels`);
              })}><Icon name="plus" size={18} />Keep this channel</button>
            ) : !page.locked && (
              <>
                <button type="button" className="secondary" onClick={() => go({ name: 'edit-channel', draft: channel, shared: page.shared ?? false })}>Edit</button>
                <button type="button" className="secondary" disabled={lineup.length < 2} onClick={() => save({ ...channel, seed: newSeed() }, () => setChanged(changed + 1))}><Icon name="shuffle" size={18} />Shuffle again</button>
                <button ref={rename} type="button" className="secondary" disabled={naming} onClick={() => setNaming(true)}>Rename</button>
                <button type="button" className="secondary" onClick={() => void remove(channel)}>Delete</button>
              </>
            )}
          </div>
          <p className="meta">{page.reason ?? (page.shared ? 'For everyone on your JellyMind server. Your place on it is your own.' : `Kept ${keptIn(library)}`)}</p>
        </div>
      </header>
      {lineup.length ? (
        <section aria-label="Up next">
          <h2>Up next</h2>
          <ol className="episodes">
            {scheduleOf(lineup, now).slice(0, UP_NEXT).map(({ entry: c, start: from, end }, i) => (
              <EpisodeRow key={`${c.round}-${c.id}`} card={c} number={i + 1} next={false} onPlay={() => start(page, i)}
                line={facts(span(from, end), ...(c.type === 'Episode' ? [c.seriesTitle, episodeCode(c)] : [c.year, c.genres[0]]), runtime(c.duration))}>
                {!page.automatic && !page.locked && <IconButton icon="close" label={`Not on this channel: ${c.seriesTitle ? `${c.seriesTitle} (${c.title})` : c.title}`} onClick={() => takeOff(channel, titleOf(c), c.seriesTitle ?? c.title)} />}
              </EpisodeRow>
            ))}
          </ol>
          <p className="meta count">{lineup.length <= UP_NEXT ? 'After that you have seen everything on this channel.' : channel.unwatched ? 'The channel carries on after these, until you have watched everything on it.' : 'The channel carries on after these, and never ends.'}</p>
        </section>
      ) : <p className="empty">{nothingOn(page)}</p>}
      {page.titles.length > 0 && <OnIt titles={page.titles} off={page.automatic || page.locked ? undefined : (title, name) => takeOff(channel, title, name)} />}
    </main>
  );
}

const REACH: [Reach, string][] = [['close', 'Close'], ['normal', 'Normal'], ['wide', 'Wide']];
/** What was being made on each page, so that it is still there on the way back from a title. */
const unsaved = new WeakMap<ChannelDraft, { c: ChannelDraft; shared: boolean }>();
export function ChannelEditor({ draft, wasShared }: { draft: ChannelDraft; wasShared: boolean }) {
  const { library, back, go, toast } = useStore();
  const [c, setC] = useState(() => unsaved.get(draft)?.c ?? draft);
  const [shared, setShared] = useState(() => unsaved.get(draft)?.shared ?? wasShared);
  const [busy, setBusy] = useState(false);
  useEffect(() => void unsaved.set(draft, { c, shared }), [draft, c, shared]);
  const on = useMemo(() => channelTitles(library.titles, c), [library, c]);
  // What it starts from is shown as chosen even when it was taken off.
  const seeds = useMemo(() => (c.items ? channelTitles(library.titles, { items: c.items }) : []), [library, c.items]);
  const off = useMemo(() => library.titles.filter((t) => c.without?.includes(t.id)), [library, c.without]);
  const shown = useMemo(() => library.titles.filter((t) => !t.hidden), [library]);
  const named = !!c.title.trim();
  const ready = named && (c.rules ? true : seeds.length > 0) && !busy;
  const save = () => {
    if (!ready) return;
    setBusy(true);
    api.saveChannel(c, library.kept === 'server' ? { shared } : undefined).then((id) => {
      unsaved.delete(draft);
      if (draft.id) back();
      else go({ name: 'channel', id }, true);
    }, (e: unknown) => {
      setBusy(false);
      toast(message(e));
    });
  };
  return (
    <main className="page editor">
      <Heading title={draft.id ? 'Edit channel' : c.rules ? 'New channel from rules' : 'New channel from shows'} back={back}
        sub={c.rules ? 'Every title that matches is on the channel, also those added to your library later' : 'Choose what the channel starts from. It fills itself with shows and movies like that, also those added to your library later'} />
      <form className="channel-form" onSubmit={(e) => {
        e.preventDefault();
        save();
      }}>
        <input type="text" className="field" aria-label="Channel name" placeholder="Name of the channel" maxLength={100} autoFocus={!draft.id} value={c.title} onChange={(e) => setC({ ...c, title: e.target.value })} spellCheck={false} />
        {c.items && <label className="switch"><input type="checkbox" role="switch" checked={!!c.alike} onChange={(e) => setC({ ...c, alike: e.target.checked })} /><span>Add titles like these</span></label>}
        <label className="switch"><input type="checkbox" role="switch" checked={!!c.unwatched} onChange={(e) => setC({ ...c, unwatched: e.target.checked })} /><span>Only what I have not watched</span></label>
        {library.kept === 'server' && <label className="switch"><input type="checkbox" role="switch" checked={shared} onChange={(e) => setShared(e.target.checked)} /><span>For everyone</span></label>}
        {c.alike && (
          <div className="reach">
            <span>How close</span><Segmented<Reach> label="How close" options={REACH} value={c.reach ?? 'normal'} onChange={(reach) => setC({ ...c, reach })} />
            <span className="meta">Wide lets in more. What is animated, scary or for another age stays off unless you start from it.</span>
          </div>
        )}
      </form>
      {off.length > 0 && (
        <section className="off" aria-label="Not on this channel">
          <p className="meta">Not on this channel. Press one to put it back.</p>
          <div className="chips">
            {off.map((t) => <button type="button" className="pill" key={t.id} aria-label={`Put ${t.title} back`} onClick={() => setC({ ...c, without: c.without?.filter((id) => id !== t.id) })}>{t.title}<Icon name="plus" size={13} /></button>)}
          </div>
        </section>
      )}
      {c.alike && <div className="leave-out"><LeaveOut c={c} from={shown} set={setC} /></div>}
      {c.rules ? <Rules c={c} rules={c.rules} on={on} set={setC} />
        : <Picker items={c.items} on={seeds} set={(items) => setC({ ...c, items, rules: undefined, without: c.without?.filter((id) => !items.includes(id) || c.items?.includes(id)) })} />}
      <div className="floating" role="group" aria-label="Save the channel">
        <span aria-live="polite">{c.alike ? `Starts from ${titlesOf(seeds.length)}` : titlesOf(on.length)}{named ? '' : ' · Give the channel a name'}</span>
        <button type="button" className="text-button" onClick={back}>Cancel</button>
        <button type="button" className="primary" disabled={!ready} onClick={save}>Save channel</button>
      </div>
    </main>
  );
}

function Picker({ items, on, set }: { items: string[]; on: Card[]; set(items: string[]): void }) {
  const { library } = useStore();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Kind>('Series');
  const shown = useMemo(() => {
    const cards = filterCards(library.titles, { type: kind === 'all' ? undefined : kind });
    return text.trim() ? search(cards, text) : sortCards(cards, 'title');
  }, [library, text, kind]);
  return (
    <>
      {on.length > 0 && (
        <div className="chips" role="group" aria-label="Chosen">
          {on.map((c) => <button type="button" className="pill on" key={c.id} aria-label={`Remove ${c.title}`} onClick={() => set(toggled(items, c.id))}>{c.title}<Icon name="close" size={13} /></button>)}
        </div>
      )}
      <div className="filters">
        <label className="field find"><Icon name="search" size={16} /><input type="text" aria-label="Find a title" placeholder="Find a title" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} /></label>
        <Segmented<Kind> label="Type" options={KINDS} value={kind} onChange={setKind} />
      </div>
      {shown.length ? <div className="grid">{shown.map((c) => <TitleCard key={c.id} card={c} picked={items.includes(c.id)} onClick={() => set(toggled(items, c.id))} />)}</div>
        : <p className="empty">{text.trim() ? 'No titles match. Try another word, or another type.' : 'There is nothing of this type in your library.'}</p>}
    </>
  );
}

/** Genres to keep off a channel, each with how many titles of `from` have it. */
function LeaveOut({ c, from, set, start }: { c: ChannelDraft; from: readonly Card[]; set(c: ChannelDraft): void; start?: boolean }) {
  const not = c.notGenres ?? [];
  const counts = new Map(not.map((g) => [g, 0]));
  for (const t of from) for (const g of t.genres) if (!c.rules?.genres?.includes(g)) counts.set(g, (counts.get(g) ?? 0) + 1);
  if (!counts.size) return null;
  return (
    <FilterGroup title="Leave out" count={not.length} start={start ?? false}>
      {[...counts].toSorted(([a], [b]) => a.localeCompare(b)).map(([g, count]) => <Option key={g} label={`Not ${g}`} count={count} on={not.includes(g)} onClick={() => set({ ...c, notGenres: toggled(not, g) })} />)}
    </FilterGroup>
  );
}

function Rules({ c, rules, on, set }: { c: ChannelDraft; rules: ChannelRules; on: Card[]; set(c: ChannelDraft): void }) {
  const { library } = useStore();
  const { unwatched, without, notGenres } = c;
  const change = (some: ChannelRules) => {
    const next = { ...rules, ...some };
    // One that is asked for is not left out as well.
    set({ ...c, rules: next, items: undefined, alike: undefined, ...(notGenres ? { notGenres: notGenres.filter((g) => !next.genres?.includes(g)) } : {}) });
  };
  // What the rules choose from, so that the counts beside them add up.
  const cards = useMemo(() => channelTitles(library.titles, { rules: { type: rules.type }, unwatched, without, notGenres }), [library, rules.type, unwatched, without, notGenres]);
  const whole = useMemo(() => channelTitles(library.titles, { rules, unwatched, without }), [library, rules, unwatched, without]);
  const all = useMemo(() => facetsOf(cards, rules), [cards, rules]);
  return (
    <div className="browse">
      <aside className="sidebar" aria-label="Rules">
        <header><h2>Rules</h2></header>
        <section><Segmented<Kind> label="Type" options={KINDS} value={rules.type ?? 'all'} onChange={(k) => change({ type: k === 'all' ? undefined : k })} /></section>
        {all.genres.length > 0 && (
          <FilterGroup title="Genre" count={rules.genres?.length ?? 0}>
            <Segmented<'any' | 'all'> label="Genres" options={[['any', 'Any of these'], ['all', 'All of these']]} value={rules.anyGenre ? 'any' : 'all'} onChange={(v) => change({ anyGenre: v === 'any' })} />
            {all.genres.map(({ value, count }) => <Option key={value} label={value} count={count} on={rules.genres?.includes(value) ?? false} onClick={() => change({ genres: toggled(rules.genres, value) })} />)}
          </FilterGroup>
        )}
        <LeaveOut c={c} from={whole} set={set} />
        <RangeGroups all={all} f={rules} set={change} />
      </aside>
      <div>
        <p className="meta count" aria-live="polite">{titlesOf(on.length)} on this channel now</p>
        <Grid cards={on} empty="No titles match these rules. Try removing one." />
      </div>
    </div>
  );
}
