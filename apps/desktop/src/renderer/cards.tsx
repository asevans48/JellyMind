import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ago, episodeCode, facts, left, progress, runtime, type Card, type ListCard, type Row, type ThemeCard } from '@jellymind/app-logic';
import { within } from './focus.ts';
import { Icon, type IconName } from './icons.tsx';
import { sized, useStore } from './store.tsx';

export function Art({ src, width, label }: { src: string | undefined; width: number; label: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={sized(src, width)} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
  ) : (
    <span className="no-art" aria-hidden>{label}</span>
  );
}

export const IconButton = ({ icon, label, onClick, on, fill, expanded, ref }: { icon: IconName; label: string; onClick(): void; on?: boolean; fill?: boolean; /** What it opens, and whether that is open. */ expanded?: { menu: 'menu' | 'dialog'; open: boolean }; ref?: React.Ref<HTMLButtonElement> }) => (
  // The label says what a press does, so it changes with the state, and "pressed" beside it would say the opposite.
  <button ref={ref} type="button" className={`icon-button${on ? ' on' : ''}`} aria-label={label} aria-haspopup={expanded?.menu} aria-expanded={expanded?.open} onClick={onClick}>
    <span className="tip" title={label}><Icon name={icon} fill={fill ?? false} /></span>
  </button>
);
/** In a list of rows, each with the same buttons, their labels say which row. */
const labelled = (label: string, card: Card, row: boolean) => (row ? `${label}: ${card.title}` : label);
export const SaveButton = ({ card, row = false }: { card: Card; row?: boolean }) => {
  const { save } = useStore();
  return <IconButton icon="heart" fill={card.favourite} on={card.favourite} label={labelled(card.favourite ? 'Remove from list' : 'Add to list', card, row)} onClick={() => save(card)} />;
};

const laterLabel = (card: Card) => (card.later ? 'Remove from Watch later' : 'Watch later');
export const LaterIcon = ({ card }: { card: Card }) => {
  const { later } = useStore();
  return <IconButton icon="clock" on={!!card.later} label={laterLabel(card)} onClick={() => later(card)} />;
};
/** In words, wherever there is room for them. */
export const LaterButton = ({ card, small = false }: { card: Card; small?: boolean }) => {
  const { later } = useStore();
  const label = labelled(laterLabel(card), card, small);
  return (
    <button type="button" className={`${small ? 'pill' : 'secondary'} later${card.later ? ' on' : ''}`} aria-label={label} onClick={() => later(card)}>
      <span className="tip text" title={label}><Icon name={card.later ? 'check' : 'plus'} size={small ? 15 : 18} />Watch later</span>
    </button>
  );
};

const STARS = [1, 2, 3, 4, 5];
/** The viewer's own rating. Pressing the star that is set takes it away. */
export const Rating = ({ card }: { card: Card }) => {
  const { rate } = useStore();
  return (
    <div className="rating" role="group" aria-label="Your rating">
      <span className="meta">{card.mine ? 'Your rating' : 'Rate it'}</span>
      {STARS.map((n) => {
        const on = n <= (card.mine ?? 0);
        const label = `${n} ${n === 1 ? 'star' : 'stars'}${n === card.mine ? ', your rating. Take your rating away' : ''}`;
        return <button type="button" key={n} className={on ? 'on' : ''} aria-label={label} onClick={() => rate(card, n === card.mine ? undefined : n)}><span className="tip" title={label}><Icon name="star" fill={on} size={22} /></span></button>;
      })}
    </div>
  );
};

export const Bar = ({ value }: { value: number }) =>
  value > 0 ? <span className="bar"><span style={{ width: `${Math.round(value * 100)}%` }} /></span> : null;

export const stars = (c: Card) => (c.rating ? `★ ${c.rating.toFixed(1)}` : '');
function caption(c: Card, wide: boolean): string {
  if (c.type === 'Episode') return facts(c.seriesTitle, episodeCode(c), c.position ? `${runtime(left(c))} left` : wide && 'Next up');
  if (c.position) return facts(`${runtime(left(c))} left`, wide && ago(c.lastPlayed, Date.now()));
  return facts(c.year, c.type === 'Movie' && runtime(c.duration), c.type === 'Series' && c.unwatched ? `${c.unwatched} unwatched` : '');
}

/** All that a card shows, in words. The title comes first, as many listen to no more. */
function spoken(c: Card, wide: boolean, picked: boolean, why: string | undefined): string {
  const about = c.type === 'Episode' ? facts(episodeCode(c), c.position ? `${runtime(left(c))} left` : wide && 'Next up') : caption(c, wide);
  return [
    wide ? `${c.position ? 'Resume' : 'Play'} ${c.seriesTitle ? `${c.seriesTitle}, ` : ''}${c.title}` : c.title,
    ...about.split(' · '), !wide && !picked && c.played && 'Watched', why,
  ].filter(Boolean).join(', ');
}

/** The larger panel shown after resting on a card. */
function Preview({ card, at, close }: { card: Card; at: DOMRect; close(): void }) {
  const { open, playCard, hide } = useStore();
  const width = 340;
  const x = Math.max(16, Math.min(at.left + at.width / 2 - width / 2, innerWidth - width - 16));
  const y = Math.max(72, Math.min(at.top - 20, innerHeight - 430));
  return (
    <div className="preview" style={{ left: x, top: y, width }} onMouseLeave={close}>
      <button type="button" className="preview-art" tabIndex={-1} aria-label={`Open ${card.title}`} onClick={() => open(card)}>
        <Art src={card.wide ?? card.poster} width={500} label={card.title} />
        <Bar value={progress(card)} />
      </button>
      <div className="preview-body">
        <h3>{card.title}</h3>
        <p className="meta">{facts(card.year, runtime(card.duration), stars(card))}</p>
        <p className="clamp2">{card.overview}</p>
        <p className="meta">{card.genres.slice(0, 3).join(', ')}</p>
        <div className="actions">
          <button type="button" className="round-play" aria-label={card.position ? 'Resume' : 'Play'} onClick={() => playCard(card)}><Icon name="play" fill /></button>
          <SaveButton card={card} />
          <LaterIcon card={card} />
          <IconButton icon="hide" on={!!card.hidden} label={card.hidden ? 'Suggest again' : 'Not interested'} onClick={() => {
            hide(card);
            close();
          }} />
          <span className="spacer" />
          <IconButton icon="right" label="Details" onClick={() => open(card)} />
        </div>
      </div>
    </div>
  );
}

export function TitleCard({ card, wide = false, onClick, why, picked }: { card: Card; wide?: boolean; onClick?: () => void; why?: string | undefined; /** Being chosen from: a click picks it. */ picked?: boolean | undefined }) {
  const { open, playCard, setPlayed, clearPosition, play, later } = useStore();
  const [rect, setRect] = useState<DOMRect>();
  const [menu, setMenu] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const stop = () => {
    clearTimeout(timer.current);
    setRect(undefined);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!rect) return;
    addEventListener('scroll', stop, true);
    return () => removeEventListener('scroll', stop, true);
  }, [rect]);
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menu) more.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
  }, [menu]);
  const act = (f: () => void) => () => {
    setMenu(false);
    f();
  };
  return (
    <div
      ref={box} className={`card ${wide ? 'wide' : 'poster'}`}
      onMouseEnter={() => {
        if (!wide && picked === undefined) timer.current = setTimeout(() => setRect(box.current?.getBoundingClientRect()), 550);
      }}
      onMouseLeave={() => {
        clearTimeout(timer.current);
        setMenu(false);
      }}
    >
      <button type="button" className="card-main" aria-label={spoken(card, wide, picked !== undefined, why)} aria-pressed={picked} onClick={onClick ?? (() => (wide ? playCard(card) : open(card)))}>
        <span className="card-art">
          <Art src={wide ? (card.wide ?? card.poster) : (card.poster ?? card.wide)} width={wide ? 500 : 300} label={card.title} />
          {wide && card.type === 'Movie' && left(card) > 0 && left(card) <= 900 && <span className="badge">Almost done</span>}
          {picked !== undefined && <span className={picked ? 'pick on' : 'pick'}>{picked && <Icon name="check" size={15} />}</span>}
          {!wide && picked === undefined && card.played && <span className="seen" title="Watched"><Icon name="check" size={14} /></span>}
          <Bar value={progress(card)} />
        </span>
        <span className="card-text"><strong>{card.title}</strong><span className="meta">{caption(card, wide)}</span>{why && <span className="why">{why}</span>}</span>
      </button>
      {wide && (
        <div ref={more} className="card-menu" onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setMenu(false)} onKeyDown={(e) => {
          if (!menu) return;
          within(more.current?.querySelector<HTMLElement>('.menu') ?? null, e);
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          more.current?.querySelector('button')?.focus();
          setMenu(false);
        }}>
          <IconButton icon="more" label={`More for ${card.title}`} expanded={{ menu: 'menu', open: menu }} onClick={() => setMenu(!menu)} />
          {menu && (
            <div className="menu" role="menu" aria-label={`More for ${card.title}`}>
              <button type="button" role="menuitem" onClick={act(() => play({ id: card.id, fromStart: true }))}>Start over</button>
              <button type="button" role="menuitem" onClick={act(() => open(card))}>Details</button>
              <button type="button" role="menuitem" onClick={act(() => void setPlayed(card, true))}>Mark as watched</button>
              <button type="button" role="menuitem" onClick={act(() => later(card))}>{card.later ? 'Remove from Watch later' : 'Watch later'}</button>
              {card.position > 0 && <button type="button" role="menuitem" onClick={act(() => clearPosition(card))}>Remove from row</button>}
            </div>
          )}
        </div>
      )}
      {rect && <Preview card={card} at={rect} close={stop} />}
    </div>
  );
}

export const Collage = ({ art }: { art: string[] }) => (
  <span className={`collage n${Math.min(4, art.length)}`}>{art.slice(0, 4).map((a) => <img key={a} src={sized(a, 300)} alt="" loading="lazy" />)}</span>
);
export function ListTile({ list }: { list: ListCard }) {
  const { go } = useStore();
  return (
    <button type="button" className="tile" onClick={() => go({ name: 'list', id: list.id })}>
      <Collage art={list.art} />
      {list.smart && <span className="pill tag">Smart</span>}
      <span className="tile-text"><strong>{list.title}</strong><span className="meta">{list.items.length} {list.items.length === 1 ? 'title' : 'titles'}</span></span>
    </button>
  );
}

export const Spark = () => <span className="spark"><Icon name="spark" fill size={16} /></span>;
export function ThemeTile({ theme }: { theme: ThemeCard }) {
  const { go, library } = useStore();
  const inside = new Set(theme.items.slice(0, 12));
  return (
    <button type="button" className="tile" onClick={() => go({ name: 'theme', id: theme.id })}>
      <Collage art={library.titles.flatMap((c) => (inside.has(c.id) && c.poster ? [c.poster] : []))} />
      <span className="tile-text"><strong><Spark />{theme.name}</strong><span className="meta">{theme.items.length} titles</span></span>
    </button>
  );
}

export function Shelf({ title, reason, onAll, wide = false, ai = false, still = false, children }: { title: string; /** Nothing in it takes the focus, so the row itself does, to be scrolled. */ still?: boolean; ai?: boolean; reason?: string | undefined; onAll?: (() => void) | undefined; wide?: boolean; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const move = (by: number) => track.current?.scrollBy({ left: by * track.current.clientWidth * 0.85, behavior: 'smooth' });
  return (
    <section
      className={`shelf${wide ? ' is-wide' : ''}`} aria-label={title}
      onMouseEnter={() => setScrolls(!!track.current && track.current.scrollWidth > track.current.clientWidth + 4)}
    >
      <header>
        <div><h2>{ai && <Spark />}{title}</h2>{reason && <p className="meta">{reason}</p>}</div>
        {onAll && <button type="button" className="text-button" aria-label={`See all, ${title}`} onClick={onAll}>See all</button>}
      </header>
      <div className="track" ref={track} {...(still ? { tabIndex: 0, role: 'group', 'aria-label': title } : {})}>{children}</div>
      {scrolls && <>
      <button type="button" className="shelf-arrow prev" aria-label={`Scroll ${title} back`} tabIndex={-1} onClick={() => move(-1)}><Icon name="left" /></button>
      <button type="button" className="shelf-arrow next" aria-label={`Scroll ${title} forward`} tabIndex={-1} onClick={() => move(1)}><Icon name="right" /></button>
      </>}
    </section>
  );
}
export function RowShelf({ row }: { row: Row }) {
  const { go, playLater } = useStore();
  const queue = row.id === 'later';
  const all = queue ? () => go({ name: 'mylist', tab: 'later' }) : row.id.startsWith('genre:')
    ? () => go({ name: 'genre', genres: [row.id.slice(6)] })
    : row.id.startsWith('theme:') ? () => go({ name: 'theme', id: row.id.slice(6) })
    : row.cards.length > 6 ? () => go({ name: 'row', id: row.id }) : undefined;
  return (
    <Shelf title={row.title} reason={row.reason} onAll={all} ai={row.ai ?? false} wide={row.shape === 'wide'}>
      {row.cards.map((c) => <TitleCard key={c.id} card={c} wide={row.shape === 'wide'} {...(queue ? { onClick: () => playLater(c.id) } : {})} />)}
    </Shelf>
  );
}
export const Grid = ({ cards, empty }: { cards: Card[]; empty: string }) =>
  cards.length ? <div className="grid">{cards.map((c) => <TitleCard key={c.id} card={c} />)}</div> : <p className="empty">{empty}</p>;
