import { useMemo, useRef, useState } from 'react';
import { addedBy, genreList, type Card, type GenreChange } from '@jellymind/app-logic';
import { api, message } from './bridge.ts';
import { Spark } from './cards.tsx';
import { Icon } from './icons.tsx';
import { keptIn, useStore } from './store.tsx';

const list = (names: readonly string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');
const said = ({ added, removed }: GenreChange) => `You ${[added.length && `added ${list(added)}`, removed.length && `took away ${list(removed)}`].filter(Boolean).join(' and ')}`;
const WHO = { viewer: 'added by you', jellymind: 'added by JellyMind' };

/** The genres of a title, with who put them there, and the way to change them by hand. */
export function TitleGenres({ card }: { card: Card }) {
  const { library, go, toast, refresh } = useStore();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState('');
  const select = useRef<HTMLSelectElement>(null);
  const { id, title, genres, byHand } = card;
  const others = useMemo(() => genreList(library.titles).map((g) => g.name).filter((g) => !genres.includes(g) && !byHand?.removed.includes(g)).toSorted(), [library, genres, byHand]);
  const work = async (change: () => Promise<void>, words: string, undo?: () => void) => {
    try {
      await change();
      toast(words, undo);
    } catch (e) {
      toast(message(e));
    }
    await refresh();
  };
  const change = (what: () => Promise<void>, words: string) => void work(what, words, () => void work(() => api.setGenres(id, byHand), `The genres of ${title} are as they were`));
  const add = (genre: string, words = `${genre} added to ${title}`) => change(() => api.setGenre(id, genre, true), words);
  return (
    <>
      <div className="chips" role="group" aria-label="Genres">
        {genres.map((g) => {
          const who = addedBy(card, g);
          const text = <>{who === 'jellymind' && <Spark />}{who === 'viewer' && <Icon name="user" size={15} />}{g}</>;
          const about = who ? { title: `${WHO[who].charAt(0).toUpperCase()}${WHO[who].slice(1)}`, 'aria-label': `${g}, ${WHO[who]}` } : {};
          const show = () => go({ name: 'genre', genres: [g] });
          return open ? (
            <span className="pill on-it" key={g}>
              <button type="button" {...about} onClick={show}>{text}</button>
              <button type="button" aria-label={`Take away ${g}`} title={`Take away ${g}`} onClick={() => change(() => api.setGenre(id, g, false), `${g} taken away from ${title}`)}><Icon name="close" size={13} /></button>
            </span>
          ) : <button type="button" className="pill" key={g} {...about} onClick={show}>{text}</button>;
        })}
        {card.type !== 'Episode' && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>Change genres</button>}
      </div>
      {open && (
        <form className="chips" aria-label="Add a genre" onSubmit={(e) => {
          e.preventDefault();
          // The button stays on, so that whoever presses it too early is not left without a place on the page.
          if (picked) add(picked);
          setPicked('');
          select.current?.focus();
        }}>
          <select ref={select} className="pill" aria-label="Genre to add" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose a genre</option>
            {others.map((g) => <option key={g}>{g}</option>)}
          </select>
          <button type="submit" className="pill"><Icon name="plus" size={15} />Add genre</button>
          {byHand?.removed.map((g) => <button type="button" className="pill" key={g} onClick={() => add(g, `${g} is back on ${title}`)}>Put {g} back</button>)}
        </form>
      )}
      {byHand && (
        <p className="meta">{said(byHand)}. Kept {keptIn(library)}. <button type="button" className="text-button" onClick={() => change(() => api.setGenres(id), `${title} has the genres it came with`)}>Undo all genre changes</button></p>
      )}
    </>
  );
}

/** In Settings: for how many titles the genres were changed, and the way back for all of them. */
export function GenreChanges({ kept }: { kept: string }) {
  const { library, toast, refresh } = useStore();
  const changed = library.titles.filter((c) => c.byHand);
  const work = (what: () => Promise<void>, words: string, undo?: () => void) => void what().then(() => toast(words, undo), (e: unknown) => toast(message(e))).then(refresh);
  const clear = () => work(() => api.clearGenres(), `Genre changes ${kept} cleared`, () => work(async () => {
    for (const c of changed) await api.setGenres(c.id, c.byHand);
  }, 'Your genre changes are back'));
  return (
    <section className="panel">
      <h2>Genres you changed</h2>
      <p>{changed.length ? `You added or took away genres on ${changed.length} ${changed.length === 1 ? 'title' : 'titles'}. Jellyfin and its other apps do not see that.` : 'None. “Change genres” on the page of a movie or show adds a genre or takes one away, without changing anything on Jellyfin.'}</p>
      {changed.length > 0 && <button type="button" className="secondary" onClick={clear}>Clear {changed.length} genre {changed.length === 1 ? 'change' : 'changes'} {kept}</button>}
    </section>
  );
}
