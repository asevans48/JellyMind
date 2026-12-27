import { useEffect, useMemo, useRef, useState } from 'react';
import { chipsOf, genreList, search, topGenres } from '@jellymind/app-logic';
import type { QueryPlan } from '@jellymind/contracts';
import type { Answer, Match } from '../api.ts';
import { api } from './bridge.ts';
import { Spark, TitleCard } from './cards.tsx';
import { Icon } from './icons.tsx';
import { useStore } from './store.tsx';

const KEY = 'recent-prompts';
export function recentPrompts(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]).filter((x) => typeof x === 'string').slice(0, 5);
  } catch {
    return [];
  }
}
const remember = (text: string) => localStorage.setItem(KEY, JSON.stringify([text, ...recentPrompts().filter((r) => r !== text)].slice(0, 5)));

/** Shown under the empty prompt. The examples come from this library, so they all find something. */
export function PromptPanel({ use }: { use(text: string): void }) {
  const { library, go } = useStore();
  const { genres, examples } = useMemo(() => {
    const list = genreList(library.titles).map((g) => g.name);
    const mine = topGenres(library.titles);
    const top = [...new Set([...mine, ...list])].slice(0, 8);
    const liked = library.titles.filter((c) => c.favourite || c.played).toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? ''))[0];
    const decades = new Map<number, number>();
    for (const c of library.titles) if (c.type === 'Movie' && c.year && !c.played && c.genres.includes(top[0] ?? '')) decades.set(Math.floor(c.year / 10) * 10, (decades.get(Math.floor(c.year / 10) * 10) ?? 0) + 1);
    const decade = [...decades].toSorted((a, b) => b[1] - a[1])[0]?.[0];
    return {
      genres: top,
      examples: [
        ...(liked ? [`Something like ${liked.title}`] : []), ...(top[0] && decade ? [`Unwatched ${top[0].toLowerCase()} movies from the ${decade}s`] : []),
        'Friends on a trip that goes wrong, under 2 hours',
      ],
    };
  }, [library]);
  const recent = recentPrompts();
  const list = (title: string, all: string[]) => all.length > 0 && (
    <section><h3>{title}</h3>{all.map((t) => <button type="button" key={t} className="prompt-line" onClick={() => use(t)}>{t}</button>)}</section>
  );
  return (
    // Pressing here must not take the focus from the prompt, which would close this first.
    <div className="prompt-panel panel" onMouseDown={(e) => e.preventDefault()}>
      <section><h3>Genres</h3><p className="chips">{genres.map((g) => <button type="button" className="pill" key={g} onClick={() => go({ name: 'genre', genres: [g] })}>{g}</button>)}</p></section>
      {list('Recent', recent)}
      {list('Try', examples)}
    </div>
  );
}

/** Answers appear as the viewer types. `enter` counts presses of Enter since the box was empty; they start what a command names. A spoken prompt arrives with its first already counted. */
export function Results({ words: q, enter }: { words: string; enter: number }) {
  const { library, go, playCard, playList, toast } = useStore();
  const [answer, setAnswer] = useState<{ q: string; found: Answer }>();
  const [thinking, setThinking] = useState(false);
  /** Follow-ups and chips taken away, which replace the prompt as the thing asked. */
  const [plan, setPlan] = useState<QueryPlan>();
  const [more, setMore] = useState('');
  const latest = useRef(0);

  const show = (found: Answer) => setAnswer({ q, found });
  const run = (work: () => Promise<Answer>, then?: () => Promise<Answer | undefined>, pause = 0) => {
    const mine = ++latest.current;
    const current = () => mine === latest.current;
    setThinking(false);
    work().then((found) => {
      if (!current()) return;
      show(found);
      if (found.sure || !then) return;
      setTimeout(() => {
        if (!current()) return;
        setThinking(true);
        then().then((better) => {
          if (current() && better) {
            show(better);
            setPlan(better.plan);
          }
        }, () => {}).finally(() => current() && setThinking(false));
      }, pause);
      // Without the index, the plain matches below stay.
    }, () => {});
  };
  const pressed = useRef(0);
  useEffect(() => {
    const now = enter !== pressed.current;
    pressed.current = enter;
    setPlan(undefined);
    // Typing pauses are common, so the language model waits for a longer one, or for Enter.
    const timer = setTimeout(() => run(() => api.ask(q), () => api.think(q), now ? 0 : 1200), now ? 0 : 150);
    return () => {
      clearTimeout(timer);
      latest.current++;
    };
  }, [q, enter]);
  // Watched and saved marks change what a plan finds.
  const known = useRef(library);
  useEffect(() => {
    if (known.current === library) return;
    known.current = library;
    if (answer?.q === q) run(() => api.ask(q, { plan: plan ?? answer.found.plan }));
  }, [library]);

  const fresh = answer?.q === q ? answer.found : undefined;
  const started = useRef(0);
  useEffect(() => {
    if (!fresh || enter === started.current) return;
    started.current = enter;
    remember(q);
    const { start } = fresh;
    if (!start) return;
    if ('list' in start) return playList(start.list);
    playCard(start.card);
    toast(start.certain ? `Playing ${start.card.title}` : `Playing ${start.card.title}, the closest match`);
  }, [fresh, enter]);

  const quick = useMemo((): Match[] => search(library.titles, q).map((card) => ({ card })), [library, q]);
  const titles = fresh ? fresh.titles : quick.length ? quick : (answer?.found.titles ?? []);
  const episodes = fresh?.episodes ?? [];
  const none = !titles.length && !episodes.length;
  const chips = fresh ? chipsOf(fresh.plan) : [];
  const genre = q.length > 1 ? genreList(library.titles).find((g) => g.name.toLowerCase().startsWith(q.toLowerCase())) : undefined;
  const start = fresh?.start;
  const control = fresh?.plan.intent === 'control';
  const narrow = (text: string) => {
    if (!fresh || !text.trim()) return;
    const before = fresh.plan;
    setMore('');
    run(() => api.ask(text, { before }).then((a) => {
      setPlan(a.plan);
      return a;
    }), () => api.think(text, { before }));
  };
  const without = (next: QueryPlan) => {
    setPlan(next);
    run(() => api.ask(q, { plan: next }));
  };
  const title = start ? ('list' in start ? `Play ${start.title}` : `Play ${start.card.title}`) : control ? 'Nothing is playing' : none && fresh ? `Nothing found for “${q}”` : `Results for “${q}”`;
  return (
    <main className="page" aria-busy={!fresh}>
      <header className="heading">
        <div>
          <h1>{title}</h1>
          {start && <p className="meta">Press Enter to start{'card' in start && !start.certain && '. This is the closest match'}</p>}
          {control && <p className="meta">That works while something is playing. Press / in the player.</p>}
          {none && fresh && !control && <p className="meta">{chips.length ? 'Take away one of these to see more.' : 'Try fewer words, a genre, or part of a title.'}</p>}
          {fresh?.meaning && !start && !none && !titles.some((m) => m.why) && !quick.length && fresh.plan.intent === 'search' && <p className="why">Closest to what you described</p>}
        </div>
        <span className="spacer" />
        {thinking && <p className="why thinking" role="status"><Spark />Reading your request</p>}
      </header>
      {(chips.length > 0 || genre) && (
        <p className="chips plan" aria-label="Understood as">
          {genre && <button type="button" className="pill" onClick={() => go({ name: 'genre', genres: [genre.name] })}>Genre: {genre.name}</button>}
          {chips.map((c) => <button type="button" className="pill ai" key={c.id} aria-label={`Remove ${c.label}`} onClick={() => without(c.without)}>{c.label}<Icon name="close" size={13} /></button>)}
        </p>
      )}
      <div className="grid">{titles.map((m) => <TitleCard key={m.card.id} card={m.card} why={m.why} />)}</div>
      {episodes.length > 0 && <section className="band"><h2>Episodes</h2><div className="grid wide-grid">{episodes.map((m) => <TitleCard key={m.card.id} card={m.card} wide />)}</div></section>}
      {fresh && !start && !control && titles.length > 3 && (
        <form className="follow-up" onSubmit={(e) => {
          e.preventDefault();
          narrow(more);
        }}>
          <Icon name="spark" size={16} />
          <input value={more} onChange={(e) => setMore(e.target.value)} aria-label="Narrow these down" placeholder="Narrow these down: only unwatched, under 2 hours…" spellCheck={false} />
        </form>
      )}
    </main>
  );
}
