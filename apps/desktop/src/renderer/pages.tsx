import { useEffect, useMemo, useState } from 'react';
import {
  addedBy, episodeCode, facts, facetsOf, filterCards, genreList, historyOf, homeRows, laterLine, left, progress, related, runtime,
  DESCENDS, newSeed, type Card, type Facets, type Filters, type HistoryFilters, type Library, type Sort,
} from '@jellymind/app-logic';
import type { AiChoice, AiServer, Details, IndexView } from '../api.ts';
import { announce } from './announce.tsx';
import { api, message } from './bridge.ts';
import { Art, Bar, Collage, Grid, IconButton, LaterButton, ListTile, Rating, RowShelf, SaveButton, Shelf, Spark, stars, ThemeTile, TitleCard } from './cards.tsx';
import { Icon } from './icons.tsx';
import { setSounds, soundsOn } from './sounds.ts';
import { GenreChanges, TitleGenres } from './title-genres.tsx';
import { keptIn, sized, useStore } from './store.tsx';

const useHome = () => {
  const { library, parts } = useStore();
  return useMemo(() => homeRows(library, Date.now(), parts), [library, parts]);
};

export function Home() {
  const { library, playCard, open, go } = useStore();
  const { hero, heroWhy, rows } = useHome();
  const lists = (kind: string) => library.lists.filter((l) => l.kind === kind);
  if (!library.titles.length) return <main className="page"><h1 className="unseen">Home</h1><p className="empty">There are no movies or shows in this library yet.</p></main>;
  return (
    <main className="home">
      <h1 className="unseen">Home</h1>
      {hero && (
        <section className="hero" aria-label={hero.title}>
          <img className="hero-art" src={sized(hero.wide, 1920)} alt="" />
          <div className="hero-text">
            <p className={heroWhy.startsWith('Top pick') ? 'hero-why ai' : 'hero-why'}>{heroWhy.startsWith('Top pick') && <Spark />}{heroWhy}</p>
            <h2>{hero.title}</h2>
            <p className="meta strong">{facts(hero.year, runtime(hero.duration), hero.genres.slice(0, 2).join(', '), stars(hero))}</p>
            <p className="clamp3">{hero.overview}</p>
            <div className="actions">
              <button type="button" className="primary" onClick={() => playCard(hero)}><Icon name="play" fill size={18} />Play</button>
              <LaterButton card={hero} />
              <SaveButton card={hero} />
              <IconButton icon="info" label="Details" onClick={() => open(hero)} />
            </div>
          </div>
        </section>
      )}
      {rows.map((r, i) => (
        <div key={r.id}>
          <RowShelf row={r} />
          {i === Math.min(3, rows.length - 1) && lists('playlist').length > 0 && (
            <Shelf title="Your playlists" wide onAll={() => go({ name: 'mylist' })}>{lists('playlist').map((l) => <ListTile key={l.id} list={l} />)}</Shelf>
          )}
          {i === Math.min(5, rows.length - 1) && lists('collection').length > 0 && (
            <Shelf title="Collections" reason={from(lists('collection'), library)} wide onAll={() => go({ name: 'genres' })}>{lists('collection').map((l) => <ListTile key={l.id} list={l} />)}</Shelf>
          )}
        </div>
      ))}
    </main>
  );
}

export function ThemePage({ id }: { id: string }) {
  const { theme, library, back } = useStore();
  const found = theme(id);
  const inside = new Set(found?.items);
  return (
    <main className="page">
      <Heading title={found?.name ?? 'This theme is gone'} sub={found && (found.description ?? 'Grouped by JellyMind from your library')} back={back} />
      {found && <Browse page={`theme:${id}`} cards={library.titles.filter((c) => inside.has(c.id))} kinds />}
    </main>
  );
}

export function RowPage({ id }: { id: string }) {
  const { back } = useStore();
  const row = useHome().rows.find((r) => r.id === id);
  return (
    <main className="page">
      <Heading title={row?.title ?? 'Nothing here now'} sub={row?.reason} back={back} />
      {row && (row.shape === 'wide' ? <div className="grid wide-grid">{row.cards.map((c) => <TitleCard key={c.id} card={c} wide />)}</div> : <Grid cards={row.cards} empty="" />)}
    </main>
  );
}

/** Without a title where the page shows it larger, below. */
export const Heading = ({ title, sub, back, children }: { title?: string; sub?: string | undefined; back?: () => void; children?: React.ReactNode }) => (
  <header className="heading">
    {back && <IconButton icon="back" label="Back" onClick={back} />}
    <div>{title && <h1>{title}</h1>}{sub && <p className="meta">{sub}</p>}</div>
    <span className="spacer" />
    {children}
  </header>
);

export function Segmented<T extends string>({ options, value, onChange, label }: { options: [T, string][]; value: T; onChange(v: T): void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => <button type="button" key={v} role="radio" aria-checked={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}
export type Kind = 'all' | 'Movie' | 'Series';
export const KINDS: [Kind, string][] = [['all', 'All'], ['Movie', 'Movies'], ['Series', 'Shows']];

function Choice({ label, value, options, onChange }: { label: string; value: number | undefined; options: [number, string][]; onChange(v: number | undefined): void }) {
  return (
    <select aria-label={label} className={value === undefined ? 'pill' : 'pill on'} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}>
      <option value="">{label}: any</option>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
}
const SORTS: Record<Sort, { label: string; up: string; down: string }> = {
  title: { label: 'Title', up: 'A to Z', down: 'Z to A' }, added: { label: 'Date added', up: 'Oldest first', down: 'Newest first' },
  rating: { label: 'Rating', up: 'Lowest first', down: 'Highest first' }, year: { label: 'Release year', up: 'Oldest first', down: 'Newest first' },
  runtime: { label: 'Runtime', up: 'Shortest first', down: 'Longest first' },
};
const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const RUNTIME_LABELS: Record<number, string> = { 60: '1 hour or less', 90: '1 to 1½ hours', 120: '1½ to 2 hours', 150: '2 to 2½ hours', Infinity: 'Over 2½ hours' };
/** Ratings have one decimal, so "7.1 – 8" is everything above 7 and up to 8. */
export const ratingLabel = (r: number | null) => (r === null ? 'Not rated' : r === 1 ? '0 – 1' : `${r - 1}.1 – ${r}`);
export const decadeLabel = (d: number | null) => (d === null ? 'Not known' : `${d}s`);
export const runtimeLabel = (r: number | null) => (r === null ? 'Not known' : (RUNTIME_LABELS[r] ?? ''));

type Group = 'watched' | 'letters' | 'genres' | 'decades' | 'ratings' | 'runtimes';
const NO_FILTERS: Pick<Filters, Group> = { watched: undefined, letters: [], genres: [], decades: [], ratings: [], runtimes: [] };
const sizeOf = (f: Filters, g: Group): number => (g === 'watched' ? Number(f.watched !== undefined) : (f[g]?.length ?? 0));
export const toggled = <T,>(list: readonly T[] | undefined, value: T): T[] => (list?.includes(value) ? list.filter((v) => v !== value) : [...(list ?? []), value]);

export function FilterGroup({ title, count, start = true, children }: { title: string; count: number; start?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(start || count > 0);
  return (
    <section>
      <button type="button" className="filter-head" aria-expanded={open} aria-label={count ? `${title}, ${count} chosen` : title} onClick={() => setOpen(!open)}>{title}{count > 0 && <span className="meta">{count}</span>}<span className="spacer" /><Icon name={open ? 'down' : 'right'} size={14} /></button>
      {open && <div role="group" aria-label={title}>{children}</div>}
    </section>
  );
}
export const Option = ({ label, count, on, onClick }: { label: string; count: number; on: boolean; onClick(): void }) => (
  <button type="button" role="checkbox" className="option" aria-label={label} aria-description={titlesOf(count)} aria-checked={on} disabled={!count && !on} onClick={onClick}>
    <span className="box">{on && <Icon name="check" size={12} />}</span>{label}<span className="spacer" /><span className="meta">{count}</span>
  </button>
);

/** Decade, rating and runtime. */
export function RangeGroups({ all, f, set }: { all: Facets; f: Filters; set(change: Filters): void }) {
  const options = (g: 'decades' | 'ratings' | 'runtimes', label: (v: number | null) => string) => all[g].map(({ value, count }) => (
    <Option key={String(value)} label={label(value)} count={count} on={f[g]?.includes(value) ?? false} onClick={() => set({ [g]: toggled(f[g], value) })} />
  ));
  return (
    <>
      {all.decades.length > 1 && <FilterGroup title="Year" count={sizeOf(f, 'decades')}>{options('decades', decadeLabel)}</FilterGroup>}
      {all.ratings.length > 1 && <FilterGroup title="Rating" count={sizeOf(f, 'ratings')}>{options('ratings', ratingLabel)}</FilterGroup>}
      {all.runtimes.length > 1 && <FilterGroup title="Runtime" count={sizeOf(f, 'runtimes')}>{options('runtimes', runtimeLabel)}</FilterGroup>}
    </>
  );
}

function Sidebar({ cards, f, set, without }: { cards: Card[]; f: Filters; set(change: Filters): void; without: readonly string[] }) {
  const all = useMemo(() => facetsOf(cards, f), [cards, f]);
  const letters = new Map(all.letters.map((l) => [l.value, l.count]));
  const genres = all.genres.filter((g) => !without.includes(g.value));
  const any = (Object.keys(NO_FILTERS) as Group[]).some((g) => sizeOf(f, g));
  return (
    <aside className="sidebar" aria-label="Filters">
      <header><h2>Filters</h2><span className="spacer" />{any && <button type="button" className="text-button" onClick={() => set(NO_FILTERS)}>Clear all</button>}</header>
      {(all.watched.length > 1 || f.watched !== undefined) && <FilterGroup title="Watched" count={sizeOf(f, 'watched')}>
        {all.watched.map(({ value, count }) => <Option key={String(value)} label={value ? 'Watched' : 'Not watched'} count={count} on={f.watched === value} onClick={() => set({ watched: f.watched === value ? undefined : value })} />)}
      </FilterGroup>}
      <FilterGroup title="Title" count={sizeOf(f, 'letters')}>
        <div className="letters">
          {LETTERS.map((l) => {
            const on = f.letters?.includes(l) ?? false;
            return <button type="button" role="checkbox" key={l} aria-label={l === '#' ? 'Numbers and signs' : l} aria-checked={on} disabled={!letters.get(l) && !on} title={titlesOf(letters.get(l) ?? 0)} onClick={() => set({ letters: toggled(f.letters, l) })}>{l}</button>;
          })}
        </div>
      </FilterGroup>
      <RangeGroups all={all} f={f} set={set} />
      {genres.length > 1 && (
        <FilterGroup title="Genre" count={sizeOf(f, 'genres')} start={false}>
          {genres.map(({ value, count }) => <Option key={value} label={value} count={count} on={f.genres?.includes(value) ?? false} onClick={() => set({ genres: toggled(f.genres, value) })} />)}
        </FilterGroup>
      )}
    </aside>
  );
}

/** What was chosen on each page, so that it is still there on the way back from a title. */
const remembered = new Map<string, { f: Filters; kind: Kind }>();
/** Titles with a sidebar of filters. `genres` are those that every title here has. */
function Browse({ page, cards, kinds, genres = [], type }: { page: string; cards: Card[]; kinds: boolean; genres?: readonly string[]; /** All cards are of it. */ type?: 'Movie' | 'Series' }) {
  const { go } = useStore();
  const [{ f, kind }, setState] = useState<{ f: Filters; kind: Kind }>(() => remembered.get(page) ?? { f: { sort: genres.length ? 'rating' : 'title' }, kind: 'all' });
  useEffect(() => void remembered.set(page, { f, kind }), [page, f, kind]);
  const set = (change: Filters) => setState({ kind, f: { ...f, ...change } });
  const ofKind = useMemo(() => (kind === 'all' ? cards : cards.filter((c) => c.type === kind)), [cards, kind]);
  const shown = useMemo(() => filterCards(ofKind, f), [ofKind, f]);
  const sort = f.sort ?? 'title';
  const down = f.descending ?? DESCENDS[sort];
  const way = SORTS[sort][down ? 'down' : 'up'];
  // A channel has no rules for first letters, or for watched titles alone.
  const rules = type && !f.letters?.length && !f.watched && (f.watched === false || (['genres', 'decades', 'ratings', 'runtimes'] as const).some((g) => sizeOf(f, g)));
  return (
    <div className="browse">
      <Sidebar cards={ofKind} f={f} set={set} without={genres} />
      <div>
        <div className="filters">
          {kinds && <Segmented<Kind> label="Type" options={KINDS} value={kind} onChange={(k) => setState({ f, kind: k })} />}
          <p className="meta" aria-live="polite">{shown.length} {shown.length === 1 ? 'title' : 'titles'}</p>
          <span className="spacer" />
          {rules && <button type="button" className="pill" onClick={() => go({ name: 'edit-channel', draft: {
            title: '', seed: newSeed(), unwatched: f.watched === false,
            rules: { type, genres: f.genres, decades: f.decades, ratings: f.ratings, runtimes: f.runtimes },
          } })}><Icon name="plus" size={14} />Make a channel from these filters</button>}
          <select aria-label="Sort" className="pill" value={sort} onChange={(e) => set({ sort: e.target.value as Sort, descending: undefined })}>
            {Object.entries(SORTS).map(([v, { label }]) => <option key={v} value={v}>Sort: {label}</option>)}
          </select>
          <button type="button" className="pill" aria-label={`${way}. Turn the order around`} onClick={() => set({ descending: !down })}><span className={down ? 'way down' : 'way'}><Icon name="up" size={14} /></span>{way}</button>
        </div>
        <Grid cards={shown} empty="No titles match these filters. Try removing one." />
      </div>
    </div>
  );
}

export function TypePage({ type }: { type: 'Movie' | 'Series' }) {
  const { library } = useStore();
  const cards = useMemo(() => library.titles.filter((c) => c.type === type), [library, type]);
  return <main className="page"><Heading title={type === 'Movie' ? 'Movies' : 'Shows'} /><Browse page={type} cards={cards} kinds={false} type={type} /></main>;
}

export function Genres() {
  const { library, parts, go } = useStore();
  const [kind, setKind] = useState<Kind>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const titles = kind === 'all' ? library.titles : library.titles.filter((c) => c.type === kind);
  const collections = library.lists.filter((l) => l.kind === 'collection');
  const count = filterCards(titles, { genres: picked }).length;
  const chosen = picked.length ? `${picked.join(' + ')} · ${titlesOf(count)}` : '';
  useEffect(() => announce(chosen), [chosen]);
  return (
    <main className="page">
      <Heading title="Genres" sub="Pick one or combine several"><Segmented<Kind> label="Type" options={KINDS} value={kind} onChange={setKind} /></Heading>
      <div className="tiles">
        {genreList(titles).map((g) => {
          const on = picked.includes(g.name);
          return (
            <div key={g.name} className={on ? 'tile-wrap on' : 'tile-wrap'}>
              <button type="button" className="tile" aria-pressed={picked.length ? on : undefined} onClick={() => (picked.length ? setPicked(on ? picked.filter((p) => p !== g.name) : [...picked, g.name]) : go({ name: 'genre', genres: [g.name] }))}>
                <Collage art={g.art} />
                <span className="tile-text"><strong>{g.name}</strong><span className="meta">{g.count} {g.count === 1 ? 'title' : 'titles'}</span></span>
              </button>
              <button type="button" className="pick" aria-pressed={on} aria-label={`Combine ${g.name}`} onClick={() => setPicked(on ? picked.filter((p) => p !== g.name) : [...picked, g.name])}>
                <Icon name={on ? 'check' : 'plus'} size={15} />
              </button>
            </div>
          );
        })}
      </div>
      {!!parts?.themes.length && !picked.length && (
        <section className="band"><h2><Spark />Themes in your library</h2><p className="meta">Grouped by JellyMind from what your titles are about</p><div className="tiles">{parts.themes.map((t) => <ThemeTile key={t.id} theme={t} />)}</div></section>
      )}
      {collections.length > 0 && (
        <section className="band"><h2>Collections</h2><p className="meta">{from(collections, library)}</p><div className="tiles">{collections.map((l) => <ListTile key={l.id} list={l} />)}</div></section>
      )}
      {picked.length > 0 && (
        <div className="floating" role="group" aria-label="Chosen genres">
          <span>{chosen}</span>
          <button type="button" className="text-button" onClick={() => setPicked([])}>Clear</button>
          <button type="button" className="primary" disabled={!count} onClick={() => go({ name: 'genre', genres: picked })}>Show titles</button>
        </div>
      )}
    </main>
  );
}

export function GenrePage({ genres }: { genres: string[] }) {
  const { library, back } = useStore();
  const cards = filterCards(library.titles, { genres });
  const by = (who: ReturnType<typeof addedBy>) => cards.filter((c) => genres.some((g) => addedBy(c, g) === who)).length;
  const [added, own] = [by('jellymind'), by('viewer')];
  return (
    <main className="page">
      <Heading title={genres.join(' + ')} sub={`${cards.length} ${cards.length === 1 ? 'title' : 'titles'} · ${cards.filter((c) => !c.played).length} unwatched${added ? ` · ${added} added by JellyMind` : ''}${own ? ` · ${own} added by you` : ''}`} back={back} />
      <Browse page={`genre:${genres.join()}`} cards={cards} genres={genres} kinds />
    </main>
  );
}

const from = (lists: { local?: boolean }[], library: Pick<Library, 'kept'>) =>
  (lists.every((l) => l.local) ? `Kept ${keptIn(library)}` : !lists.some((l) => l.local) ? 'From your server' : library.kept === 'server' ? 'From Jellyfin and your JellyMind server' : 'From your server and this device');
/** The queue: what plays, one after the other. */
function Later() {
  const { library, playLater, open, first } = useStore();
  const { later } = library;
  if (!later.length) return <p className="empty">Nothing to watch later yet. Use “Watch later” on any movie, show or episode to queue it here.</p>;
  return (
    <>
      <p className="buttons"><button type="button" className="primary" disabled={!later.some((l) => l.ids.length)} onClick={() => playLater()}><Icon name="play" fill size={18} />Play all</button></p>
      <p className="meta count">Titles leave by themselves once you finish them. The queue is kept {keptIn(library)}.</p>
      <ol className="episodes">
        {later.map((l, i) => (
          <EpisodeRow key={l.card.id} card={l.card} number={i + 1} next={false} onPlay={() => (l.ids[0] ? playLater(l.ids[0]) : open(l.card))} line={laterLine(l)}>
            {i > 0 && <IconButton icon="top" label={`Move to the top: ${l.card.title}`} onClick={() => first(l.card)} />}
          </EpisodeRow>
        ))}
      </ol>
    </>
  );
}

const WITHIN: [number, string][] = [[1, 'last 24 hours'], [7, 'last 7 days'], [30, 'last 30 days'], [90, 'last 90 days']];
export const titlesOf = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'title' : 'titles'}`;
/** What was watched or started, and the way to clear it. */
function History() {
  const { library, status, toast, refresh } = useStore();
  const [f, setF] = useState<HistoryFilters>({});
  /** Undefined until the viewer asks to clear something. */
  const [picked, setPicked] = useState<ReadonlySet<string>>();
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => historyOf(library, f, Date.now()), [library, f]);
  // Only what can be seen is ever cleared.
  const chosen = shown.filter((c) => picked?.has(c.id)).map((c) => c.id);
  const pick = (ids: Iterable<string>) => {
    setPicked(new Set(ids));
    setSure(false);
  };
  const stop = () => {
    setPicked(undefined);
    setSure(false);
  };
  const filter = (change: HistoryFilters) => {
    setF({ ...f, ...change });
    setSure(false);
  };
  const clear = async () => {
    setBusy(true);
    try {
      const done = await api.clearHistory(chosen);
      toast(done < chosen.length ? `Cleared ${done} of ${titlesOf(chosen.length)}. Your server refused the rest` : `${titlesOf(done)} cleared from your history`);
      stop();
    } catch (e) {
      toast(message(e));
    }
    await refresh();
    setBusy(false);
  };
  return (
    <>
      <div className="filters">
        <Segmented<Kind> label="Type" options={KINDS} value={f.type === 'Movie' || f.type === 'Series' ? f.type : 'all'} onChange={(k) => filter({ type: k === 'all' ? undefined : k })} />
        <Choice label="Watched" value={f.watchedWithin} options={WITHIN} onChange={(watchedWithin) => filter({ watchedWithin })} />
        <Choice label="Added" value={f.addedWithin} options={WITHIN} onChange={(addedWithin) => filter({ addedWithin })} />
        <span className="spacer" />
        {!picked && shown.length > 0 && <button type="button" className="secondary" onClick={() => pick([])}>Clear history</button>}
      </div>
      <p className="meta count" aria-live="polite">{titlesOf(shown.length)}</p>
      {!picked ? <Grid cards={shown} empty={Object.values(f).some(Boolean) ? 'Nothing in your history matches these filters.' : 'Titles you watch will show up here.'} /> : (
        <div className="grid">
          {shown.map((c) => (
            <TitleCard key={c.id} card={c} picked={picked.has(c.id)} onClick={() => {
              if (!busy) pick(picked.has(c.id) ? [...picked].filter((id) => id !== c.id) : [...picked, c.id]);
            }} />
          ))}
        </div>
      )}
      {picked && (
        <div className="floating" role="group" aria-label="Clear history">
          {sure ? (
            <div role="alertdialog" aria-labelledby="sure" aria-describedby="sure-what" onKeyDown={(e) => {
              if (e.key !== 'Escape' || busy) return;
              e.stopPropagation();
              setSure(false);
            }}>
              <span className="ask">
                <strong id="sure">Clear {titlesOf(chosen.length)} from your history?</strong>
                <span className="meta" id="sure-what">{status.readOnly
                  ? `Watched marks and places to resume are cleared ${keptIn(library)} only. ${library.kept === 'server' ? 'Jellyfin' : 'Your server'} keeps its own.`
                  : 'Watched marks and places to resume are removed from your server, for all your devices. They cannot be brought back.'}</span>
              </span>
              <button type="button" className="text-button" autoFocus disabled={busy} onClick={() => setSure(false)}>Back</button>
              <button type="button" className="primary" disabled={busy} onClick={() => void clear()}>{busy ? 'Clearing' : 'Clear them'}</button>
            </div>
          ) : (
            <>
              <span aria-live="polite">{chosen.length ? `${titlesOf(chosen.length)} chosen` : 'Choose what to clear'}</span>
              <button type="button" className="text-button" onClick={() => pick(chosen.length === shown.length ? [] : shown.map((c) => c.id))}>{chosen.length === shown.length && chosen.length ? 'Choose none' : `Choose all ${shown.length}`}</button>
              <button type="button" className="text-button" onClick={stop}>Cancel</button>
              <button type="button" className="primary" disabled={!chosen.length} onClick={() => setSure(true)}>Clear</button>
            </>
          )}
        </div>
      )}
    </>
  );
}

type Tab = 'saved' | 'later' | 'progress' | 'playlists' | 'history';
export function MyList({ at }: { at?: Tab | undefined }) {
  const { library, go } = useStore();
  const [tab, setTab] = useState<Tab>(at ?? 'saved');
  const saved = library.titles.filter((c) => c.favourite);
  const history = useMemo(() => historyOf(library, {}, Date.now()), [library]);
  const playlists = library.lists.filter((l) => l.kind === 'playlist');
  return (
    <main className="page">
      <Heading title="My list" sub={`${saved.length} saved · ${saved.filter((c) => !c.played).length} unwatched`} />
      <div className="filters">
        <Segmented<Tab>
          label="Section" value={tab} onChange={setTab}
          options={[['saved', `Saved ${saved.length}`], ['later', `Watch later ${library.later.length}`], ['progress', `In progress ${library.finish.length + library.next.length}`], ['playlists', `Playlists ${playlists.length}`], ['history', `History ${history.length}`]]}
        />
      </div>
      {tab === 'saved' && <Grid cards={saved} empty="Nothing saved yet. Use the heart on any title to keep it here." />}
      {tab === 'history' && <History />}
      {tab === 'later' && <Later />}
      {tab === 'progress' && (
        <>
          {!library.finish.length && !library.next.length && <p className="empty">Nothing in progress.</p>}
          {library.finish.length > 0 && <section className="band"><h2>Movies to finish</h2><div className="grid wide-grid">{library.finish.map((c) => <TitleCard key={c.id} card={c} wide />)}</div></section>}
          {library.next.length > 0 && <section className="band"><h2>Shows in progress</h2><div className="grid wide-grid">{library.next.map((c) => <TitleCard key={c.id} card={c} wide />)}</div></section>}
        </>
      )}
      {tab === 'playlists' &&
        <>
          <p><button type="button" className="secondary" onClick={() => go({ name: 'console' })}><Icon name="plus" size={18} />New playlist</button></p>
          {playlists.length > 0 && <div className="tiles band">{playlists.map((l) => <ListTile key={l.id} list={l} />)}</div>}
          {!library.playlistsAvailable && <p className="empty">Add an API key in Settings to see all the playlists on your server here.</p>}
          {library.playlistsAvailable && !playlists.length && <p className="empty">You have no playlists with movies or shows yet.</p>}
        </>}
    </main>
  );
}

const shuffled = (ids: string[]) => ids.map((id) => ({ id, r: Math.random() })).toSorted((a, b) => a.r - b.r).map((x) => x.id);

export function ListPage({ id }: { id: string }) {
  const { list, back, play, open, toast, library, go } = useStore();
  const found = list(id);
  const [cards, setCards] = useState<Card[]>();
  useEffect(() => {
    api.listItems(id).then(setCards, (e: unknown) => toast(message(e)));
  }, [id, library]);
  if (!found) return <main className="page"><Heading title="This list is gone" back={back} /></main>;
  const playable = (cards ?? []).filter((c) => c.type !== 'Series');
  const start = (order: Card[]) => {
    const first = Math.max(0, order.findIndex((c) => !c.played));
    const ids = order.map((c) => c.id);
    const [head, ...queue] = ids.slice(first);
    if (head) play({ id: head, queue });
  };
  const upNext = playable.find((c) => !c.played);
  return (
    <main className="page">
      <Heading back={back} />
      <header className="list-head">
        <Collage art={found.art} />
        <div>
          <p className="meta">{found.kind === 'playlist' ? 'Playlist' : 'Collection'}</p>
          <h1>{found.title}{found.smart && ' '}{found.smart && <span className="pill tag inline">Smart</span>}</h1>
          <p className="meta">{facts(titlesOf(found.items.length), runtime(playable.reduce((s, c) => s + (c.duration ?? 0), 0)))}</p>
          <div className="actions">
            <button type="button" className="primary" disabled={!playable.length} onClick={() => start(playable)}><Icon name="play" fill size={18} />Play all</button>
            <button type="button" className="secondary" disabled={!playable.length} onClick={() => {
              const [head, ...queue] = shuffled(playable.map((c) => c.id));
              if (head) play({ id: head, queue });
            }}><Icon name="shuffle" size={18} />Shuffle</button>
            {!found.smart && <button type="button" className="secondary" onClick={() => go({ name: 'console', list: id })}>Change</button>}
          </div>
          <p className="meta">{found.local ? `Kept ${keptIn(library)}` : found.smart ? 'Filled by rules on your Jellyfin server' : 'On your Jellyfin server'}</p>
        </div>
      </header>
      {found.kind === 'collection' ? <Grid cards={cards ?? []} empty="" /> : (
        <ol className="episodes">
          {cards?.map((c, i) => (
            <EpisodeRow key={`${c.id}-${i}`} card={c} number={i + 1} next={c.id === upNext?.id}
              onPlay={() => (c.type === 'Series' ? open(c) : play({ id: c.id, queue: cards.slice(i + 1).filter((x) => x.type !== 'Series').map((x) => x.id) }))}
              line={c.type === 'Episode' ? facts(c.seriesTitle, episodeCode(c), runtime(c.duration)) : facts(c.year, runtime(c.duration), c.genres[0])} />
          ))}
        </ol>
      )}
    </main>
  );
}

export function EpisodeRow({ card, number, line, next, onPlay, children }: { card: Card; number: number; line: string; next: boolean; onPlay(): void; children?: React.ReactNode }) {
  const { setPlayed } = useStore();
  const about = [`Play ${card.title}`, `number ${number}`, ...line.split(' · '), card.position > 0 && `${runtime(left(card))} left`, card.played && 'watched', next && 'up next'];
  return (
    <li className={`episode${card.played ? ' done' : ''}${next ? ' current' : ''}`}>
      <button type="button" className="episode-main" aria-label={about.filter(Boolean).join(', ')} onClick={onPlay}>
        <span className="episode-art"><Art src={card.wide} width={300} label={String(number)} /><Bar value={progress(card)} /></span>
        <span className="episode-text"><strong><span className="num">{number}</span>{card.title}</strong><span className="meta">{line}</span><span className="clamp2 dim">{card.overview}</span></span>
      </button>
      {next && <span className="pill on">Up next</span>}
      {children}
      <LaterButton card={card} small />
      <SaveButton card={card} row />
      <IconButton icon="check" on={card.played} label={`${card.played ? 'Mark as not watched' : 'Mark as watched'}: ${card.title}`} onClick={() => void setPlayed(card, !card.played)} />
    </li>
  );
}

const seasonName = (s: number) => (s ? `Season ${s}` : 'Specials');
export function TitlePage({ id }: { id: string }) {
  const { library, back, play, setPlayed, go, toast, hide } = useStore();
  const [details, setDetails] = useState<Details>();
  const [season, setSeason] = useState<number>();
  const [alike, setAlike] = useState<Card[]>();
  useEffect(() => {
    let current = true;
    api.similar(id).then((cards) => current && setAlike(cards), () => {});
    return () => {
      current = false;
    };
  }, [id, library]);
  useEffect(() => {
    let current = true;
    api.details(id).then((d) => current && setDetails(d), (e: unknown) => {
      toast(message(e));
      back();
    });
    return () => {
      current = false;
    };
  }, [id, library]);
  // What is already known shows at once; the rest fills in.
  const card = details?.card.id === id ? details.card : library.titles.find((c) => c.id === id);
  if (!card) return <main className="page"><p className="empty">Loading…</p></main>;
  const d = details?.card.id === id ? details : undefined;
  const episodes = d?.episodes ?? [];
  const next = library.next.find((c) => c.seriesId === id) ?? episodes.find((e) => !e.played) ?? episodes[0];
  const seasons = [...new Set(episodes.map((e) => e.season ?? 0))];
  const shown = season ?? next?.season ?? seasons[0];
  const inSeason = episodes.filter((e) => (e.season ?? 0) === (shown ?? 0));
  const crew = (role: string) => d?.people.filter((p) => p.role === role).map((p) => p.name).join(', ');
  return (
    <main className="title-page">
      <section className="hero detail">
        {card.wide && <img className="hero-art" src={sized(card.wide, 1920)} alt="" />}
        <div className="back"><IconButton icon="back" label="Back" onClick={back} /></div>
        <div className="hero-text">
          <h1>{card.title}</h1>
          <p className="meta strong">{facts(card.year, card.type === 'Series' ? seasons.filter(Boolean).length > 0 && `${seasons.filter(Boolean).length} ${seasons.filter(Boolean).length === 1 ? 'season' : 'seasons'}` : runtime(card.duration), stars(card), d?.quality.split(' · ')[0])}</p>
          <TitleGenres card={card} />
          <p className="overview">{card.overview}</p>
          {card.position > 0 && <p className="resume-line"><Bar value={progress(card)} /><span className="meta">{runtime(left(card))} left</span></p>}
          {card.type === 'Series' && next && <p className="meta strong">{next.position ? 'Continue' : 'Next up'}: {facts(episodeCode(next), next.title, runtime(next.position ? left(next) : next.duration))}</p>}
          <div className="actions">
            {card.type === 'Series'
              ? <button type="button" className="primary" disabled={!next} onClick={() => next && play({ id: next.id })}><Icon name="play" fill size={18} />{next ? `${next.position ? 'Resume' : 'Play'} ${episodeCode(next)}` : 'Play'}</button>
              : <button type="button" className="primary" onClick={() => play({ id })}><Icon name="play" fill size={18} />{card.position ? 'Resume' : 'Play'}</button>}
            {card.position > 0 && <button type="button" className="secondary" onClick={() => play({ id, fromStart: true })}>Start over</button>}
            <LaterButton card={card} />
            <SaveButton card={card} />
            <IconButton icon="check" on={card.played} label={card.played ? 'Mark as not watched' : 'Mark as watched'} onClick={() => void setPlayed(card, !card.played)} />
            <IconButton icon="hide" on={!!card.hidden} label={card.hidden ? 'Suggest again' : 'Not interested'} onClick={() => hide(card)} />
          </div>
          <Rating card={card} />
          {d?.collections.map((l) => <button key={l.id} type="button" className="text-button" onClick={() => go({ name: 'list', id: l.id })}>Part of {l.title}</button>)}
        </div>
      </section>
      {episodes.length > 0 && (
        <section className="band inset">
          <div className="tabs">
            <div role="tablist" aria-label="Seasons">
              {seasons.map((s) => <button type="button" role="tab" key={s} aria-selected={s === shown} aria-controls="episodes" onClick={() => setSeason(s)}>{seasonName(s)}</button>)}
            </div>
            <span className="spacer" />
            <span className="meta">{inSeason.filter((e) => e.played).length} of {inSeason.length} watched</span>
          </div>
          <div role="tabpanel" id="episodes" aria-label={seasonName(shown ?? 0)}>
            <ol className="episodes">{inSeason.map((e) => <EpisodeRow key={e.id} card={e} number={e.episode ?? 0} next={e.id === next?.id} line={runtime(e.duration)} onPlay={() => play({ id: e.id })} />)}</ol>
          </div>
        </section>
      )}
      {!!d?.people.length && (
        <Shelf title="Cast and crew" still>
          {d.people.map((p, i) => (
            <div className="person" key={`${p.name}-${i}`}>
              <span className="face"><Art src={p.photo} width={300} label={p.name.split(' ').map((w) => w[0]).slice(0, 2).join('')} /></span>
              <strong>{p.name}</strong><span className="meta">{p.role}</span>
            </div>
          ))}
        </Shelf>
      )}
      {alike?.length ? <RowShelf row={{ id: 'related', title: 'More like this', shape: 'poster', cards: alike }} />
        : <RowShelf row={{ id: 'related', title: 'In the same genres', shape: 'poster', cards: related(library.titles, card, 6) }} />}
      {d && (
        <section className="band inset">
          <h2>Details</h2>
          <dl className="facts">
            {([['Director', crew('Director')], ['Writers', crew('Writer')], ['Studio', d.studios.join(', ')], ['Audio tracks', d.audio.join(', ')], ['Subtitles', d.subtitles.join(', ')], ['File', d.quality]] as const)
              .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </section>
      )}
    </main>
  );
}

const indexLine = (i: IndexView): string => {
  const total = i.items.toLocaleString();
  switch (i.state) {
    case 'starting': return 'Starting…';
    case 'reading': return 'Reading your library…';
    case 'learning': return `Learning what your titles are about: ${i.learned.toLocaleString()} of ${total}. Searches by name already work.`;
    case 'failed': return 'The search index is not running. Search only matches words in titles and descriptions.';
    case 'ready': return i.model ? `${total} movies, shows and episodes can be found by name or by what they are about.` : `${total} movies, shows and episodes can be found by name. There is no embeddings model, so searches do not understand meaning.`;
  }
};
function useIndex(): IndexView | undefined {
  const [index, setIndex] = useState<IndexView>();
  useEffect(() => {
    void api.index().then(setIndex, () => {});
    return api.onIndex(setIndex);
  }, []);
  return index;
}
const queueLine = ({ limit, waiting }: NonNullable<IndexView['queue']>) => `${limit === 1 ? '1 request' : `${limit} requests`} at a time. ${waiting} waiting.`;
function IndexPanel() {
  const index = useIndex();
  const [address, setAddress] = useState('');
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!index) return null;
  const use = (url?: string) => {
    setBusy(true);
    setProblem(undefined);
    api.useServer(url).then(() => setOpen(false), (e: unknown) => setProblem(message(e))).finally(() => setBusy(false));
  };
  return (
    <section className="panel">
      <h2>Search</h2>
      <p>{indexLine(index)}</p>
      {index.remedy && <p className="warning">{index.remedy}.</p>}
      {index.sorted && index.sorted.done < index.sorted.total && index.state !== 'failed' && <p className="meta">Matching titles to more genres: {index.sorted.done.toLocaleString()} of {index.sorted.total.toLocaleString()}. This runs once, and waits while you search.</p>}
      {index.server && <p className="meta">The index is on the JellyMind server at {index.server}, which every device can share. It also keeps your ratings, lists, channels and Watch later queue, so they are the same on all your devices.</p>}
      {index.server && index.queue && <p className="meta">Its AI server takes {queueLine(index.queue)}</p>}
      {index.problem && <p className="warning">{index.problem}. Search finds titles by name until then.</p>}
      {index.model && <p className="meta">{index.builtIn ? (index.server ? `The model (${index.model}) runs on that server.` : `The model (${index.model}) runs on this computer. Nothing is sent anywhere.`) : `The model (${index.model}) runs on your AI server.`}</p>}
      {index.server ? <button type="button" className="secondary" disabled={busy} onClick={() => use()}>Use this computer instead</button>
        : open ? (
          <form className="server" onSubmit={(e) => {
            e.preventDefault();
            use(address);
          }}>
            <label>JellyMind server address<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="http://media-box:8765" spellCheck={false} autoFocus /></label>
            <p className="meta">Your Jellyfin sign-in is sent to it with each question, so it can check what you may see. Your ratings, lists, channels and Watch later queue are copied to it once, and kept there from then on. Use only a server you trust.</p>
            <button type="submit" className="secondary" disabled={busy || !address.trim()}>{busy ? 'Checking' : 'Use this server'}</button>
          </form>
        ) : <button type="button" className="secondary" onClick={() => setOpen(true)}>Use a JellyMind server</button>}
      {problem && <p className="warning" role="alert">{problem}</p>}
    </section>
  );
}

/** Beside a sign-in, for listing playlists. */
function ApiKey() {
  const { status, toast } = useStore();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = (to: string | undefined) => {
    setBusy(true);
    setProblem(undefined);
    api.setApiKey(to).then(() => {
      setOpen(false);
      setKey('');
      toast(to ? 'API key saved' : 'API key removed');
    }, (e: unknown) => setProblem(message(e))).finally(() => setBusy(false));
  };
  return (
    <>
      <p>{status.hasApiKey ? 'Your playlists are listed with an API key.' : 'Without an API key, Jellyfin has no safe way to list your playlists.'}</p>
      {open ? (
        <form className="server" onSubmit={(e) => {
          e.preventDefault();
          set(key);
        }}>
          <label>API key<input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></label>
          <p className="meta">An administrator makes one in the Jellyfin Dashboard, under API Keys. It is used only to list playlists.</p>
          <p className="buttons">
            <button type="submit" className="secondary" disabled={busy || !key.trim()}>{busy ? 'Checking' : 'Save key'}</button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
          </p>
        </form>
      ) : (
        <p className="buttons">
          <button type="button" className="secondary" onClick={() => setOpen(true)}>{status.hasApiKey ? 'Change API key' : 'Add an API key'}</button>
          {status.hasApiKey && <button type="button" className="secondary" disabled={busy} onClick={() => set(undefined)}>Remove it</button>}
        </p>
      )}
      {problem && <p className="warning" role="alert">{problem}</p>}
    </>
  );
}

/** What each kind of model is for, and what happens without one. */
const JOBS = [
  ['llm', 'Understanding longer requests', 'Not used'], ['stt', 'Speech', 'Built in'], ['embeddings', 'Search by meaning', 'Built in'],
] as const;
function AiPanel() {
  const index = useIndex();
  const [now, setNow] = useState<AiServer>();
  const [form, setForm] = useState<AiChoice>();
  const [models, setModels] = useState<string[]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const read = () => void api.aiServer().then(setNow, () => {});
  useEffect(read, []);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    work().catch((e: unknown) => setProblem(message(e))).finally(() => setBusy(false));
  };
  const close = () => {
    setForm(undefined);
    setModels(undefined);
    read();
  };
  const change = (part: Partial<AiChoice>) => setForm((f) => f && { ...f, ...part });
  return (
    <section className="panel">
      <h2>AI server</h2>
      {now ? (
        <>
          <p>{now.url}</p>
          <dl className="facts">{JOBS.map(([job, label, without]) => <div key={job}><dt>{label}</dt><dd>{now[job] ?? without}</dd></div>)}</dl>
          {index?.queue && !index.server && <p className="meta">Takes {queueLine(index.queue)}</p>}
        </>
      ) : <p>Search, recommendations and speech run on this computer. An AI server of your own can also work out longer requests.</p>}
      {now?.fromEnvironment ? <p className="meta">This server comes from your settings files.</p> : form ? (
        <form className="server" onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            if (models) {
              await api.useAiServer(form);
              return close();
            }
            const found = await api.aiModels(form.url, form.key);
            if (!found.length) throw new Error('That server offers no models');
            setModels(found);
          });
        }}>
          <label>AI server address<input value={form.url} disabled={!!models} onChange={(e) => change({ url: e.target.value })} placeholder="http://ai-box:4000" spellCheck={false} autoFocus /></label>
          <label>AI server key<input type="password" value={form.key ?? ''} disabled={!!models} onChange={(e) => change({ key: e.target.value })} placeholder={now?.hasKey ? 'Unchanged' : 'If it needs one'} /></label>
          {models && JOBS.map(([job, label, without]) => (
            <label key={job}>{label}
              <select value={form[job] ?? ''} onChange={(e) => change({ [job]: e.target.value })}>
                <option value="">{without}</option>
                {models.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
          ))}
          <p className="meta">Your requests, and titles with their descriptions, are sent to the models chosen here. Speech is too, if you choose a model for it.</p>
          <p className="buttons">
            <button type="submit" className="secondary" disabled={busy || !form.url.trim()}>{busy ? 'Checking' : models ? 'Use these' : 'Choose models'}</button>
            <button type="button" className="secondary" onClick={close}>Cancel</button>
          </p>
        </form>
      ) : (
        <p className="buttons">
          <button type="button" className="secondary" onClick={() => setForm({ url: now?.url ?? '', ...(now?.llm ? { llm: now.llm } : {}), ...(now?.stt ? { stt: now.stt } : {}), ...(now?.embeddings ? { embeddings: now.embeddings } : {}) })}>{now ? 'Change' : 'Use an AI server'}</button>
          {now && <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => {
            await api.useAiServer(undefined);
            close();
          })}>Stop using it</button>}
        </p>
      )}
      {problem && <p className="warning" role="alert">{problem}</p>}
    </section>
  );
}

/** Only where there is something to speak to. */
function Speaking() {
  const [on, setOn] = useState(soundsOn);
  if (!useIndex()?.hears) return null;
  return (
    <section className="panel">
      <h2>Speaking</h2>
      <label className="switch"><input type="checkbox" role="switch" checked={on} onChange={(e) => {
        setSounds(e.target.checked);
        setOn(e.target.checked);
      }} /><span><strong>Microphone sounds</strong><span className="meta">A short sound tells you when JellyMind starts and stops listening</span></span></label>
    </section>
  );
}

export function Settings() {
  const { status, toast, refresh, library, go } = useStore();
  const watched = useMemo(() => historyOf(library, {}, Date.now()).length, [library]);
  const [changes, setChanges] = useState(status.localChanges);
  useEffect(() => {
    void api.status().then((s) => s.phase === 'ready' && setChanges(s.localChanges));
  }, []);
  return (
    <main className="page narrow">
      <Heading title="Settings" />
      <section className="panel">
        <h2>Server</h2>
        <dl className="facts">
          <div><dt>Connected to</dt><dd>{status.server} · Jellyfin {status.version}</dd></div>
          <div><dt>Watching as</dt><dd>{status.user}</dd></div>
        </dl>
        {status.warnings.map((w) => <p className="warning" key={w}>{w}</p>)}
        {status.fromEnvironment ? <p className="meta">This connection comes from your settings files.</p>
          : (
            <>
              <p className="meta">{status.remembered ? "You stay signed in on this device. The sign-in is encrypted with a key that it keeps for you." : 'You will be signed out when JellyMind closes.'}</p>
              <ApiKey />
              <button type="button" className="secondary" onClick={() => void api.signOut()}>Sign out</button>
            </>
          )}
      </section>
      <section className="panel">
        <h2>Watch history</h2>
        <p>{watched ? `You have watched or started ${titlesOf(watched)}. ${watched === 1 ? 'It shapes' : 'They shape'} what JellyMind recommends.` : 'You have not watched anything yet.'}</p>
        <button type="button" className="secondary" disabled={!watched} onClick={() => go({ name: 'mylist', tab: 'history' })}>See or clear watch history</button>
      </section>
      <IndexPanel />
      <AiPanel />
      <Speaking />
      <GenreChanges kept={keptIn(library)} />
      <section className="panel">
        <h2>{status.readOnly ? 'Read-only mode is on' : 'Read-only mode is off'}</h2>
        <p>{status.readOnly
          ? `JellyMind only reads from this server. Saved titles, watched marks, playback positions and new lists ${library.kept === 'server' ? 'are kept on your JellyMind server' : 'stay on this device'} and other Jellyfin apps do not see them.`
          : 'Saved titles, watched marks, playback positions and the lists you change in the Console are sent to your server. JellyMind never changes your files or their details.'}</p>
        {status.readOnly && (
          <button type="button" className="secondary" disabled={!changes} onClick={() => {
            void api.clearLocalChanges().then(refresh).then(() => {
              setChanges(0);
              toast(`Changes ${keptIn(library)} cleared`);
            }).catch((e: unknown) => toast(message(e)));
          }}>Clear {changes} {changes === 1 ? 'change' : 'changes'} {keptIn(library)}</button>
        )}
      </section>
    </main>
  );
}
