import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { queueFrom, type Card, type HomeParts, type Library } from '@jellymind/app-logic';
import type { Status } from '../api.ts';
import { api, message } from './bridge.ts';
import { newsOf } from '@jellymind/agents/outcome';
import { isJob } from '@jellymind/agents/steps';
import type { Desk, TaskState } from '@jellymind/agents/types';
import { ChannelEditor, ChannelPage, Channels } from './channels.tsx';
import { Connect } from './connect.tsx';
import { Console } from './console.tsx';
import { announce, Announcer } from './announce.tsx';
import { keepFocus, landNext, moveFocus, returnTo, spotNow, type Spot } from './focus.ts';
import { Icon } from './icons.tsx';
import { GenrePage, Genres, Home, ListPage, MyList, RowPage, Settings, ThemePage, TitlePage, TypePage } from './pages.tsx';
import { Player } from './player.tsx';
import { PromptPanel, Results } from './prompt.tsx';
import { useVoice, VoiceButton } from './voice.tsx';
import { StoreContext, type PlayRequest, type Store, type View } from './store.tsx';

export function App() {
  const [status, setStatus] = useState<Status>({ phase: 'loading' });
  useEffect(() => {
    const off = api.onStatus(setStatus);
    void api.status().then(setStatus);
    return off;
  }, []);
  useEffect(keepFocus, []);
  return <><Announcer /><Phase status={status} /></>;
}
function Phase({ status }: { status: Status }) {
  if (status.phase === 'connect') return <><div className="drag" /><Connect key={status.problem ?? ''} status={status} /></>;
  if (status.phase === 'error') {
    return <main className="connect"><div className="panel connect-card"><h1>Can't open your library</h1><p role="alert">{status.message}</p><button type="button" className="primary" onClick={() => void api.retry()}>Try again</button></div></main>;
  }
  if (status.phase === 'loading') return <Loading />;
  return <Main status={status} />;
}
const Loading = () => <main className="connect"><div className="drag" /><p className="loading" role="status"><span className="spinner" />Opening your library</p></main>;

interface Place { view: View; scroll: number; /** What had the focus when it was left. */ spot?: Spot | undefined }
interface Toast { id: number; text: string; undo?: () => void }
/** Long enough to read. With Undo, long enough to get to it as well. */
const [TOAST_MS, UNDO_MS] = [6000, 12_000];
const TABS: [View['name'], string][] = [['home', 'Home'], ['movies', 'Movies'], ['shows', 'Shows'], ['genres', 'Genres'], ['channels', 'Channels'], ['mylist', 'My list'], ['console', 'Console']];

function Main({ status }: { status: Extract<Status, { phase: 'ready' }> }) {
  const [library, setLibrary] = useState<Library>();
  const [parts, setParts] = useState<HomeParts>();
  const [places, setPlaces] = useState<Place[]>([{ view: { name: 'home' }, scroll: 0 }]);
  const [playing, setPlaying] = useState<PlayRequest>();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [text, setText] = useState('');
  const [enter, setEnter] = useState(0);
  const [asking, setAsking] = useState(false);
  const [hears, setHears] = useState(false);
  const prompt = useRef<HTMLInputElement>(null);
  const place = places.at(-1) ?? { view: { name: 'home' }, scroll: 0 };
  const { view } = place;

  const toast = useCallback((words: string, undo?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text: words, ...(undo ? { undo } : {}) }]);
    announce(words);
    const leave = () => {
      // Not from under the hand of somebody who is about to press it.
      if (document.querySelector('.toasts:hover, .toasts:focus-within')) setTimeout(leave, 1000);
      else setToasts((t) => t.filter((x) => x.id !== id));
    };
    setTimeout(leave, undo ? UNDO_MS : TOAST_MS);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const [now, home] = await Promise.all([api.library(), api.home().catch(() => undefined)]);
      setLibrary(now);
      if (home) setParts(home);
    } catch (e) {
      toast(message(e));
    }
  }, [toast]);
  useEffect(() => {
    void refresh();
    void api.index().then((i) => {
      setHears(i.hears);
      tellRemedy(i.remedy);
    }, () => {});
    const learn = () => void api.home().then((home) => home && setParts(home), () => {});
    // Recommended rows appear as soon as movies and shows have been learned.
    let usable = false;
    // Once: it starts several times before it gives up. Settings goes on saying it.
    let told = false;
    const tellRemedy = (remedy?: string) => {
      if (remedy && !told) toast(remedy);
      told ||= !!remedy;
    };
    const off = [
      api.onLibraryChanged(() => void refresh()), api.onHomeChanged(learn),
      api.onIndex((i) => {
        if (i.usable && !usable) learn();
        usable = i.usable;
        setHears(i.hears);
        tellRemedy(i.remedy);
      }),
    ];
    return () => off.forEach((f) => f());
  }, [refresh]);

  const go = useCallback((to: View, instead = false) => {
    setText('');
    const scroll = document.documentElement.scrollTop;
    const spot = spotNow();
    setPlaces((p) => [...p.slice(0, -1).slice(-30), ...(instead ? [] : [{ ...(p.at(-1) as Place), scroll, spot }]), { view: to, scroll: 0 }]);
  }, []);
  const earlier = places.at(-2)?.spot;
  const back = useCallback(() => {
    returnTo(earlier);
    setPlaces((p) => (p.length > 1 ? p.slice(0, -1) : [{ view: { name: 'home' }, scroll: 0 }]));
  }, [earlier]);
  useLayoutEffect(() => {
    document.documentElement.scrollTop = place.scroll;
  }, [place, text === '']);

  /** What follows on a channel, unless the viewer has moved on. */
  const more = useCallback((of: PlayRequest, next: NonNullable<PlayRequest['channel']>['next']) => {
    setPlaying((now) => (now === of && now.channel ? { ...now, channel: { ...now.channel, next } } : now));
  }, []);
  const closePlayer = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    setPlaying(undefined);
    // The player reports where it stopped as it closes; read after that.
    setTimeout(() => void refresh(), 300);
  }, [refresh]);

  const undo = (t: Toast) => {
    t.undo?.();
    setToasts((all) => all.filter((x) => x.id !== t.id));
  };
  const undoing = useRef<Toast>(undefined);
  undoing.current = toasts.findLast((t) => t.undo);
  useEffect(() => {
    if (playing) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement;
      if ((e.key === '/' && !typing) || (e.key === 'k' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        prompt.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement?.closest('.prompt-panel')) {
        prompt.current?.focus();
        setAsking(false);
      } else if (e.key === 'Escape') {
        if (text) setText('');
        else if (!typing && places.length > 1) back();
        setAsking(false);
        prompt.current?.blur();
      } else if (e.key === 'z' && (e.metaKey || e.ctrlKey) && !typing && undoing.current) {
        e.preventDefault();
        undo(undoing.current);
      } else moveFocus(e);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [playing, text, places.length, back]);

  useEffect(() => {
    if (!text) setEnter(0);
  }, [text]);
  const [said, setSaid] = useState<{ text: string }>();
  /** A job is done in the console, wherever it was asked for. */
  const submit = (words: string) => {
    if (isJob(words)) {
      if (view.name !== 'console') go({ name: 'console' });
      setText('');
      return void api.startTask(words).catch((e: unknown) => toast(message(e)));
    }
    setText(words);
    setEnter((n) => n + 1);
  };
  // Speaking is as deliberate as pressing Enter.
  const voice = useVoice((words) => (view.name === 'console' && !text ? setSaid({ text: words }) : submit(words)), toast, hears && !playing);

  useEffect(() => {
    // "Listening" is not said: the microphone would hear it. A sound tells it, see sounds.ts.
    if (voice.state === 'reading') announce('One moment');
  }, [voice.state]);

  const inConsole = useRef(false);
  inConsole.current = view.name === 'console' && !text.trim() && !playing;
  useEffect(() => {
    let known: ReadonlyMap<string, TaskState> | undefined;
    // Said here and nowhere else, so that nothing is said twice when the console opens.
    const look = ({ tasks }: Desk) => {
      if (known) announce(newsOf(known, tasks, inConsole.current));
      known = new Map(tasks.map((t) => [t.id, t.state]));
    };
    const off = api.onDesk(look);
    // How things stood at the start is no news.
    api.desk().then((desk) => known ?? look(desk), () => {});
    return off;
  }, []);

  const store = useMemo((): Store | undefined => {
    if (!library) return undefined;
    const attempt = async (f: () => Promise<void>) => {
      try {
        await f();
      } catch (e) {
        toast(message(e));
      }
      await refresh();
    };
    const favourite = (card: Card, on: boolean) => {
      // Shown at once, then confirmed.
      const set = (list: Card[]) => list.map((c) => (c.id === card.id ? { ...c, favourite: on } : c));
      setLibrary((l) => l && { ...l, titles: set(l.titles), finish: set(l.finish), next: set(l.next) });
      return attempt(() => api.setFavourite(card.id, on));
    };
    const setLater = (card: Card, on: boolean, spot?: number) => {
      setLibrary((l) => l && { ...l, titles: l.titles.map((c) => (c.id === card.id ? { ...c, later: on } : c)) });
      return attempt(() => api.setLater(card.id, on, spot));
    };
    const placeOf = (card: Card) => library.later.findIndex((l) => l.card.id === card.id);
    const setPlayed = async (card: Card, on: boolean) => {
      const spot = placeOf(card);
      await attempt(async () => {
        await api.setPlayed(card.id, on);
        toast(on ? `${card.title} marked as watched` : `${card.title} marked as not watched`, () => void attempt(async () => {
          await api.setPlayed(card.id, !on);
          // Marking it as watched took it off the queue.
          if (on && spot >= 0) await api.setLater(card.id, true, spot);
        }));
      });
    };
    const open = (card: Card) => go({ name: 'title', id: card.type === 'Episode' && card.seriesId ? card.seriesId : card.id });
    return {
      library, parts, status, view, go, back, open, toast, refresh, setPlayed,
      play: setPlaying,
      playCard: (card) => {
        if (card.type !== 'Series') return setPlaying({ id: card.id });
        const next = library.next.find((c) => c.seriesId === card.id);
        if (next) return setPlaying({ id: next.id });
        api.details(card.id).then((d) => {
          const episode = d.episodes.find((e) => !e.played) ?? d.episodes[0];
          if (episode) setPlaying({ id: episode.id });
          else toast('This show has no episodes yet');
        }, (e: unknown) => toast(message(e)));
      },
      playList: (id) => {
        api.listItems(id).then((cards) => {
          const order = cards.filter((c) => c.type !== 'Series');
          const [head, ...queue] = order.slice(Math.max(0, order.findIndex((c) => !c.played))).map((c) => c.id);
          if (head) setPlaying({ id: head, queue });
          else toast('There is nothing to play in this list');
        }, (e: unknown) => toast(message(e)));
      },
      save: (card) => {
        const on = !card.favourite;
        void favourite(card, on);
        toast(on ? `${card.title} added to your list` : `${card.title} removed from your list`, () => void favourite(card, !on));
      },
      hide: (card) => {
        const set = (on: boolean) => {
          setLibrary((l) => l && { ...l, titles: l.titles.map((c) => (c.id === card.id ? { ...c, hidden: on } : c)) });
          void attempt(() => api.setHidden(card.id, on));
        };
        set(!card.hidden);
        toast(card.hidden ? `${card.title} may be suggested again` : `${card.title} will not be suggested`, () => set(!!card.hidden));
      },
      rate: (card, stars) => {
        const set = (mine: number | undefined) => {
          setLibrary((l) => l && { ...l, titles: l.titles.map(({ mine: was, ...c }) => {
            const now = c.id === card.id ? mine : was;
            return { ...c, ...(now ? { mine: now } : {}) };
          }) });
          return attempt(() => api.setRating(card.id, mine));
        };
        announce(stars ? `Rated ${stars} of 5 stars` : 'Your rating is taken away');
        void set(stars);
      },
      later: (card) => {
        const spot = placeOf(card);
        const on = !card.later;
        void setLater(card, on);
        toast(on ? `${card.title} added to Watch later` : `${card.title} removed from Watch later`, () => void setLater(card, !on, on || spot < 0 ? undefined : spot));
      },
      first: (card) => void attempt(() => api.setLater(card.id, true, 0)),
      playLater: (id) => {
        const request = queueFrom(library.later, id);
        if (request) setPlaying(request);
      },
      theme: (id) => parts?.themes.find((t) => t.id === id),
      clearPosition: (card) => void attempt(async () => {
        await api.clearPosition(card.id);
        toast(`${card.title} removed`);
      }),
      list: (id) => library.lists.find((l) => l.id === id),
    };
  }, [library, parts, status, view, go, back, toast, refresh]);
  if (!store) return <Loading />;

  const words = text.trim();
  return (
    <StoreContext.Provider value={store}>
      <div className="shell" inert={!!playing}>
        <nav className="nav" aria-label="Main">
          <button type="button" className="brand" onClick={() => go({ name: 'home' })}><span className="dot" />JellyMind</button>
          <div className="nav-tabs">
            {TABS.map(([name, label]) => (
              <button type="button" key={name} aria-current={!words && view.name === name ? 'page' : undefined} onClick={() => go({ name } as View)}>{label}</button>
            ))}
          </div>
          <div className="prompt-box" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setAsking(false)}>
          <label className="prompt">
            <Icon name="spark" size={18} />
            <input ref={prompt} value={text} onChange={(e) => setText(e.target.value)} aria-description={asking && !words ? 'Press the down arrow for ideas' : undefined} placeholder={voice.state === 'listening' ? 'Listening…' : voice.state === 'reading' ? 'One moment…' : 'Ask for anything to watch'} aria-label="Search"
              onFocus={() => setAsking(true)} onKeyDown={(e) => e.key === 'Enter' && text.trim() && submit(text)} spellCheck={false} />
            {text ? <button type="button" aria-label="Clear search" onClick={() => setText('')}><Icon name="close" size={16} /></button> : voice.state === 'off' && <kbd aria-hidden>/</kbd>}
            {hears && <VoiceButton voice={voice} />}
          </label>
          {asking && !words && <PromptPanel use={(idea) => {
            prompt.current?.focus();
            submit(idea);
          }} leave={() => {
            landNext();
            setAsking(false);
          }} />}
          </div>
          {status.readOnly && <button type="button" className="pill tag" aria-label="Read-only is on. See Settings" onClick={() => go({ name: 'settings' })}>Read-only</button>}
          <button type="button" className="avatar" aria-label="Settings" aria-current={!words && view.name === 'settings' ? 'page' : undefined} title={status.user} onClick={() => go({ name: 'settings' })}>{status.user.slice(0, 1).toUpperCase()}</button>
        </nav>
        {words ? <Results words={words} enter={enter} /> : <Page view={view} said={said} />}
        <div className="toasts">
          {toasts.map((t) => (
            <div className="toast" key={t.id}>{t.text}{t.undo && <button type="button" className="text-button" aria-label={`Undo: ${t.text}`} title={navigator.platform.startsWith('Mac') ? '⌘Z' : 'Ctrl+Z'} onClick={() => undo(t)}>Undo</button>}</div>
          ))}
        </div>
      </div>
      {playing && <Player request={playing} close={closePlayer} hears={hears} more={more} />}
    </StoreContext.Provider>
  );

}

function Page({ view, said }: { view: View; said: { text: string } | undefined }) {
  switch (view.name) {
    case 'home': return <Home />;
    case 'movies': return <TypePage key="movies" type="Movie" />;
    case 'shows': return <TypePage key="shows" type="Series" />;
    case 'genres': return <Genres />;
    case 'channels': return <Channels />;
    case 'channel': return <ChannelPage key={view.id} id={view.id} />;
    case 'edit-channel': return <ChannelEditor key={view.draft.id ?? view.draft.seed} draft={view.draft} wasShared={view.shared ?? false} />;
    case 'mylist': return <MyList key={view.tab ?? ''} at={view.tab} />;
    case 'settings': return <Settings />;
    case 'console': return <Console about={view.list} said={said} />;
    case 'genre': return <GenrePage key={view.genres.join()} genres={view.genres} />;
    case 'row': return <RowPage id={view.id} />;
    case 'title': return <TitlePage key={view.id} id={view.id} />;
    case 'theme': return <ThemePage key={view.id} id={view.id} />;
    case 'list': return <ListPage key={view.id} id={view.id} />;
  }
}
