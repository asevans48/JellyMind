import { useEffect, useMemo, useState } from 'react';
import { channelTitles, episodeCode, facetsOf, facts, filterCards, newSeed, runtime, search, sortCards, type Card, type Channel, type ChannelDraft, type ChannelRules } from '@jellymind/app-logic';
import type { ChannelCard, ChannelPage as Page } from '../api.ts';
import { api, message } from './bridge.ts';
import { Collage, Grid, Spark, TitleCard } from './cards.tsx';
import { Icon } from './icons.tsx';
import { decadeLabel, EpisodeRow, FilterGroup, Heading, KINDS, Option, RangeGroups, ratingLabel, runtimeLabel, Segmented, titlesOf, toggled, type Kind } from './pages.tsx';
import { useStore } from './store.tsx';

const kindOf = (c: ChannelCard) => (c.automatic ? 'Made for you' : c.channel.rules ? 'From rules' : 'From shows');

function ChannelTile({ card }: { card: ChannelCard }) {
  const { go } = useStore();
  return (
    <button type="button" className="tile" onClick={() => go({ name: 'channel', id: card.channel.id })}>
      <Collage art={card.art} />
      {!card.automatic && <span className="pill tag">{kindOf(card)}</span>}
      <span className="tile-text"><strong>{card.automatic && <Spark />}{card.channel.title}</strong><span className="meta">{titlesOf(card.count)}</span></span>
    </button>
  );
}

export function Channels() {
  const { library, parts, go, toast } = useStore();
  const [all, setAll] = useState<ChannelCard[]>();
  // Similar titles get better once the library has been learned, which is when `parts` arrive.
  useEffect(() => {
    let current = true;
    api.channels().then((c) => current && setAll(c), (e: unknown) => toast(message(e)));
    return () => {
      current = false;
    };
  }, [library, parts, toast]);
  const start = (what: { items: string[] } | { rules: ChannelRules }) => go({ name: 'edit-channel', draft: { title: '', order: 'shuffle', seed: newSeed(), ...what } });
  const automatic = all?.filter((c) => c.automatic) ?? [];
  const own = all?.filter((c) => !c.automatic) ?? [];
  return (
    <main className="page">
      <Heading title="Channels" sub="Episodes and movies that play one after another, like a TV channel">
        <button type="button" className="secondary" onClick={() => start({ items: [] })}><Icon name="plus" size={18} />New channel from shows</button>
        <button type="button" className="secondary" onClick={() => start({ rules: { anyGenre: true } })}><Icon name="plus" size={18} />New channel from rules</button>
      </Heading>
      {automatic.length > 0 && (
        <section aria-label="For you"><h2>For you</h2><p className="meta count">From what you are watching. They change as you watch.</p><div className="tiles">{automatic.map((c) => <ChannelTile key={c.channel.id} card={c} />)}</div></section>
      )}
      <section className={automatic.length ? 'band' : ''} aria-label="Your channels">
        <h2>Your channels</h2><p className="meta count">Kept on this device</p>
        {!all ? <p className="meta" role="status">Loading…</p>
          : own.length ? <div className="tiles">{own.map((c) => <ChannelTile key={c.channel.id} card={c} />)}</div>
          : <p className="empty">You have no channels yet. Choose some shows, or set rules and let the channel fill itself.</p>}
      </section>
    </main>
  );
}

/** The rules in words. */
function wordsFor({ type, genres = [], anyGenre, decades = [], ratings = [], runtimes = [] }: ChannelRules): string {
  return facts(
    type === 'Movie' ? 'Movies' : type === 'Series' ? 'Shows' : 'Movies and shows', genres.join(anyGenre ? ' or ' : ' and '), decades.map(decadeLabel).join(' or '),
    ratings.length > 0 && `Rating ${ratings.map(ratingLabel).join(' or ')}`, runtimes.map(runtimeLabel).join(' or '),
  );
}
function nothingOn({ count, channel }: Page): string {
  if (count && channel.unwatched) return 'You have watched everything on this channel.';
  if (count) return 'The shows on this channel have no episodes yet.';
  if (!channel.rules) return 'The titles on this channel are not in your library any more.';
  return channel.unwatched ? 'No titles you have not watched match these rules.' : 'No titles match these rules.';
}

export function ChannelPage({ id }: { id: string }) {
  const { library, back, go, play, toast } = useStore();
  /** Null once it is known to be gone. */
  const [page, setPage] = useState<Page | null>();
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    let current = true;
    api.channel(id).then((p) => current && setPage(p ?? null), (e: unknown) => toast(message(e)));
    return () => {
      current = false;
    };
  }, [id, library, changed, toast]);
  if (page === null) return <main className="page"><Heading title="This channel is gone" back={back} /></main>;
  if (!page) return <main className="page"><Heading title="" back={back} /><p className="meta" role="status">Loading…</p></main>;
  const { channel, lineup } = page;
  const save = (draft: ChannelDraft, then: (id: string) => void) => void api.saveChannel(draft).then(then, (e: unknown) => toast(message(e)));
  const start = (from: number) => {
    const [head, ...queue] = lineup.slice(from).map((c) => c.id);
    if (head) play({ id: head, queue });
  };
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
      <Heading title="" back={back} />
      <header className="list-head">
        <Collage art={page.art} />
        <div>
          <p className="meta">{page.automatic && <Spark />}{kindOf(page)}</p>
          <h1>{channel.title}</h1>
          <p className="meta">{facts(titlesOf(page.count), channel.order === 'shuffle' ? 'Shuffled' : 'In order', channel.unwatched && 'Only what you have not watched')}</p>
          {channel.rules && <p className="meta">{wordsFor(channel.rules)}</p>}
          <div className="actions">
            <button type="button" className="primary" disabled={!lineup.length} onClick={() => start(0)}><Icon name="play" fill size={18} />Play</button>
            {page.automatic ? (
              <button type="button" className="secondary" onClick={() => save({ ...channel, id: undefined }, (kept) => {
                go({ name: 'channel', id: kept }, true);
                toast(`${channel.title} added to your channels`);
              })}><Icon name="plus" size={18} />Keep this channel</button>
            ) : (
              <>
                <button type="button" className="secondary" onClick={() => go({ name: 'edit-channel', draft: channel })}>Edit</button>
                {channel.order === 'shuffle' && <button type="button" className="secondary" disabled={lineup.length < 2} onClick={() => save({ ...channel, seed: newSeed() }, () => setChanged(changed + 1))}><Icon name="shuffle" size={18} />Shuffle again</button>}
                <button type="button" className="secondary" onClick={() => void remove(channel)}>Delete</button>
              </>
            )}
          </div>
          <p className="meta">{page.reason ?? 'Kept on this device'}</p>
        </div>
      </header>
      {lineup.length ? (
        <section aria-label="Up next">
          <h2>Up next</h2>
          <ol className="episodes">
            {lineup.map((c, i) => (
              <EpisodeRow key={`${i}-${c.id}`} card={c} number={i + 1} next={false} onPlay={() => start(i)}
                line={c.type === 'Episode' ? facts(c.seriesTitle, episodeCode(c), runtime(c.duration)) : facts(c.year, runtime(c.duration), c.genres[0])} />
            ))}
          </ol>
        </section>
      ) : <p className="empty">{nothingOn(page)}</p>}
    </main>
  );
}

/** What was being made on each page, so that it is still there on the way back from a title. */
const unsaved = new WeakMap<ChannelDraft, ChannelDraft>();
export function ChannelEditor({ draft }: { draft: ChannelDraft }) {
  const { library, back, go, toast } = useStore();
  const [c, setC] = useState(() => unsaved.get(draft) ?? draft);
  const [busy, setBusy] = useState(false);
  useEffect(() => void unsaved.set(draft, c), [draft, c]);
  const on = useMemo(() => channelTitles(library.titles, c), [library, c]);
  const named = !!c.title.trim();
  const ready = named && (c.rules ? true : on.length > 0) && !busy;
  const save = () => {
    if (!ready) return;
    setBusy(true);
    api.saveChannel(c).then((id) => {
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
        sub={c.rules ? 'Every title that matches is on the channel, also those added to your library later' : 'Choose shows, and movies if you like. Each show goes on after the last episode you watched'} />
      <form className="channel-form" onSubmit={(e) => {
        e.preventDefault();
        save();
      }}>
        <input type="text" className="field" aria-label="Channel name" placeholder="Name of the channel" maxLength={100} autoFocus={!draft.id} value={c.title} onChange={(e) => setC({ ...c, title: e.target.value })} spellCheck={false} />
        <Segmented<Channel['order']> label="Order" options={[['shuffle', 'Shuffle'], ['order', 'In order']]} value={c.order} onChange={(order) => setC({ ...c, order })} />
        <label className="switch"><input type="checkbox" role="switch" checked={!!c.unwatched} onChange={(e) => setC({ ...c, unwatched: e.target.checked })} /><span>Only what I have not watched</span></label>
      </form>
      {c.rules ? <Rules rules={c.rules} on={on} unwatched={!!c.unwatched} set={(rules) => setC({ ...c, rules, items: undefined })} />
        : <Picker items={c.items} on={on} set={(items) => setC({ ...c, items, rules: undefined })} />}
      <div className="floating" role="group" aria-label="Save the channel">
        <span aria-live="polite">{titlesOf(on.length)}{named ? '' : ' · Give the channel a name'}</span>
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

function Rules({ rules, on, unwatched, set }: { rules: ChannelRules; on: Card[]; unwatched: boolean; set(rules: ChannelRules): void }) {
  const { library } = useStore();
  const change = (some: ChannelRules) => set({ ...rules, ...some });
  // What the rules choose from, so that the counts beside them add up.
  const cards = useMemo(() => channelTitles(library.titles, { rules: { type: rules.type }, unwatched }), [library, rules.type, unwatched]);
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
        <RangeGroups all={all} f={rules} set={change} />
      </aside>
      <div>
        <p className="meta count" aria-live="polite">{titlesOf(on.length)} on this channel now</p>
        <Grid cards={on} empty="No titles match these rules. Try removing one." />
      </div>
    </div>
  );
}
