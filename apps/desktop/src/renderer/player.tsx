import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clock, entriesAfter, episodeCode, facts, readControl, related, runtime, type Card, type Cue } from '@jellymind/app-logic';
import type { Playback, Track } from '../api.ts';
import { announce } from './announce.tsx';
import { api, message } from './bridge.ts';
import { Art, IconButton, Spark, TitleCard } from './cards.tsx';
import { usingKeys, within } from './focus.ts';
import { Icon } from './icons.tsx';
import { useStore, type PlayRequest } from './store.tsx';
import { useVoice, VoiceButton } from './voice.tsx';

const hevc = document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"') !== '';

/** Entries of a channel asked for at the start of each. One is enough, and the rest is for when the next cannot be read. */
const AHEAD = 6;
/** What plays after this. Undefined at the end of a list. */
function following({ channel, queue }: PlayRequest, p: Playback): PlayRequest | undefined {
  if (channel) {
    const [head, ...next] = channel.next;
    return head && { id: head.id, channel: { id: channel.id, round: head.round, next } };
  }
  const [head, ...rest] = queue ?? [p.next?.id];
  return head === undefined ? undefined : { id: head, ...(queue ? { queue: rest as string[] } : {}) };
}

/** One load of the video. Converted video cannot be searched, so moving starts another run. */
interface Run { n: number; from: number; direct: boolean; audio: number; subtitle: number | undefined }

/** The player over the page. It takes the focus itself, as its keys work anywhere in it. */
function Frame({ ref, className = '', children, ...rest }: React.ComponentProps<'main'>) {
  const own = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!own.current?.contains(document.activeElement)) own.current?.focus({ preventScroll: true });
  }, []);
  return <main ref={(el) => {
    own.current = el;
    if (ref && typeof ref === 'object') ref.current = el;
  }} className={`player ${className}`} tabIndex={-1} aria-label="Player" {...rest}>{children}</main>;
}
/** Turns, and says so when it takes long. */
function Spinner() {
  useEffect(() => {
    const timer = setTimeout(() => announce('Loading'), 1500);
    return () => clearTimeout(timer);
  }, []);
  return <span className="spinner" />;
}

type More = (of: PlayRequest, next: NonNullable<PlayRequest['channel']>['next']) => void;
export function Player({ request, close, hears, more }: { request: PlayRequest; close(): void; hears: boolean; more: More }) {
  const [opened, setOpened] = useState<{ of: string; playback: Playback }>();
  const [problem, setProblem] = useState('');
  const { id, fromStart } = request;
  // The same title may come round again on a small channel.
  const [channel, round] = [request.channel?.id, request.channel?.round];
  const of = `${id} ${round}`;
  const playback = opened?.of === of ? opened.playback : undefined;
  useEffect(() => {
    let current = true;
    setOpened(undefined);
    setProblem('');
    api.play(id, { hevc, ...(fromStart ? { fromStart } : {}), ...(channel !== undefined && round !== undefined ? { channel: { id: channel, round } } : {}) }).then(
      (p) => (current ? setOpened({ of, playback: p }) : void api.progress(p.key, p.startAt, 'stop')),
      (e: unknown) => current && setProblem(message(e)),
    );
    return () => {
      current = false;
    };
  }, [id, fromStart, channel, round, of]);
  if (problem) return <Frame><div className="player-message"><h1 className="unseen">Player</h1><p role="alert">{problem}</p><button type="button" className="secondary" autoFocus onClick={close}>Back</button></div></Frame>;
  if (!playback) return <Frame><div className="player-message"><h1 className="unseen">Player</h1><Spinner /></div></Frame>;
  return <Screen key={playback.key} p={playback} request={request} close={close} hears={hears} more={more} />;
}

function Screen({ p, request, close, hears, more }: { p: Playback; request: PlayRequest; close(): void; hears: boolean; more: More }) {
  const { play, toast } = useStore();
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLElement>(null);
  const captions = useRef<HTMLButtonElement>(null);
  const lists = useRef<HTMLDivElement>(null);
  /** The position is being dragged. Keys and screen readers move it without that. */
  const dragging = useRef(false);
  const [run, setRun] = useState<Run>({ n: 1, from: p.startAt, direct: p.direct, audio: 0, subtitle: undefined });
  const [at, setAt] = useState(p.startAt);
  const [drag, setDrag] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
  /** The last run that has shown a picture. */
  const [begun, setBegun] = useState(0);
  const [ended, setEnded] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [idle, setIdle] = useState(false);
  const [menu, setMenu] = useState(false);
  const [line, setLine] = useState('');
  const [say, setSay] = useState<string>();
  const [heard, setHeard] = useState('');
  const cues = useRef<Cue[]>([]);
  const position = useRef(p.startAt);
  const current = useRef(run);
  current.current = run;

  const start = useCallback((change: Partial<Run>) => {
    cues.current = [];
    setLine('');
    setWaiting(true);
    setFailed(false);
    setRun((r) => ({ ...r, from: position.current, ...change, n: r.n + 1 }));
  }, []);
  const seek = useCallback((to: number) => {
    const target = Math.max(0, Math.min(to, p.duration - 1));
    position.current = target;
    setAt(target);
    setEnded(false);
    if (current.current.direct && video.current) video.current.currentTime = target;
    else start({ from: target });
  }, [p.duration, start]);
  // Quick repeats of the arrow keys become one move.
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const moveTo = useCallback((to: number) => {
    const target = Math.max(0, Math.min(to, p.duration - 1));
    position.current = target;
    setAt(target);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = undefined;
      seek(target);
      // The slider says it by itself.
      if (!document.activeElement?.matches('.scrub input')) announce(clock(target));
    }, 250);
  }, [p.duration, seek]);
  const nudge = useCallback((by: number) => moveTo(position.current + by), [moveTo]);
  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    announce(v.paused ? 'Playing' : 'Paused');
    void (v.paused ? v.play().catch(() => {}) : v.pause());
  }, []);
  const full = useCallback(() => void (document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen()), []);

  // Exactly one start and one stop for each opened title.
  useEffect(() => {
    void api.progress(p.key, p.startAt, 'start').catch(() => {});
    const timer = setInterval(() => {
      if (!video.current?.paused) void api.progress(p.key, position.current, 'tick').catch(() => {});
    }, 10_000);
    return () => {
      clearInterval(timer);
      clearTimeout(pending.current);
      void api.progress(p.key, position.current, 'stop').catch((e: unknown) => toast(message(e)));
    };
  }, [p.key, p.startAt]);

  // What follows on a channel is asked for again with each entry, once that is known to have begun. So it does
  // not end, and an episode that was passed over is still the next of its show.
  const asked = useRef(request);
  asked.current = request;
  useEffect(() => {
    const { channel } = asked.current;
    if (!channel) return;
    api.channel(channel.id, { entries: AHEAD }).then((c) => {
      more(asked.current, entriesAfter(c?.lineup ?? [], { id: p.itemId, round: channel.round }).map(({ id, round }) => ({ id, round })));
    }, () => {});
  }, [p.key, p.itemId, more]);

  useEffect(() => api.onCues((key, n, some) => {
    if (key === p.key && n === current.current.n) cues.current.push(...some);
  }), [p.key]);
  useEffect(() => {
    const timer = setInterval(() => {
      const v = video.current;
      if (!v || v.readyState < 2 || pending.current) return;
      const now = (current.current.direct ? 0 : current.current.from) + v.currentTime;
      position.current = now;
      setAt(now);
      setLine(cues.current.filter((c) => c.start <= now && c.end > now).map((c) => c.text).join('\n'));
    }, 100);
    return () => clearInterval(timer);
  }, []);
  // Each jump gets a new <video>. The old one would keep its connection, and with it the ffmpeg behind it, until the
  // browser tidies up, and only so many connections can be open at once.
  useEffect(() => {
    const v = video.current;
    return () => {
      v?.removeAttribute('src');
      v?.load();
    };
  }, [run.n, ended]);
  useEffect(() => {
    if (video.current) {
      video.current.volume = volume;
      video.current.muted = muted;
    }
  }, [volume, muted]);

  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), 3000);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(idleTimer.current);
  }, [wake, begun]);

  const louder = useCallback((by: number) => {
    const to = Math.round(Math.max(0, Math.min(1, volume + by)) * 100) / 100;
    setVolume(to);
    if (!document.activeElement?.matches('.volume')) announce(`Volume ${Math.round(to * 100)} percent`);
  }, [volume]);
  const mute = useCallback(() => {
    announce(muted ? 'Sound on' : 'Muted');
    setMuted(!muted);
  }, [muted]);
  const closeMenu = useCallback(() => {
    setMenu(false);
    if (usingKeys()) captions.current?.focus();
  }, []);
  useEffect(() => {
    if (menu) lists.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus();
  }, [menu]);
  useEffect(() => {
    const keys: Record<string, () => void> = {
      ' ': toggle, k: toggle, ArrowLeft: () => nudge(-10), ArrowRight: () => nudge(10), f: full, m: mute,
      ArrowUp: () => louder(0.1), ArrowDown: () => louder(-0.1),
      '/': () => setSay(''), Escape: () => (menu ? closeMenu() : close()),
    };
    const onKey = (e: KeyboardEvent) => {
      // Any key shows the controls again, as Tab moves through them.
      wake();
      const onVolume = e.target instanceof HTMLElement && e.target.matches('.volume');
      const action = onVolume && e.key === 'ArrowLeft' ? () => louder(-0.1) : onVolume && e.key === 'ArrowRight' ? () => louder(0.1) : keys[e.key];
      const onButton = e.target instanceof HTMLButtonElement && e.key === ' ';
      if (!action || e.metaKey || e.ctrlKey || onButton || ended || (e.target instanceof HTMLInputElement && e.target.type === 'text')) return;
      e.preventDefault();
      action();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [toggle, nudge, full, close, wake, louder, mute, menu, closeMenu, ended]);

  const next = following(request, p);
  const nextId = next?.id;
  const playNext = next ? () => play(next) : undefined;
  const src = run.direct ? `${p.base}/src/${p.key}` : `${p.base}/play/${p.key}?t=${run.from.toFixed(3)}&a=${run.audio}&n=${run.n}${run.subtitle === undefined ? '' : `&s=${run.subtitle}`}`;
  const choose = (audio: number, subtitle: number | undefined) => {
    if (menu) closeMenu();
    // Only the first audio track without subtitles can be played from the file as it is.
    const direct = p.direct && audio === 0 && subtitle === undefined;
    // What plays now is better than nothing.
    if (!direct && p.cannotConvert) return toast(p.cannotConvert);
    start({ audio, subtitle, direct });
  };
  /** Carries out a typed command, and says what happened. */
  const obey = (text: string): string => {
    const c = readControl(text);
    const find = (tracks: Track[], language: string) => tracks.find((t) => t.label.toLowerCase().includes(language))?.index;
    const v = video.current;
    switch (c?.do) {
      case undefined: return 'Try “back 30 seconds”, “subtitles on” or “next episode”';
      case 'pause': v?.pause(); return 'Paused';
      case 'play': void v?.play().catch(() => {}); return 'Playing';
      case 'restart': seek(0); return 'From the start';
      case 'move': seek(position.current + c.by); return `${Math.abs(c.by)} seconds ${c.by < 0 ? 'back' : 'forward'}`;
      case 'mute': setMuted(true); return 'Muted';
      case 'unmute': setMuted(false); return 'Sound on';
      case 'louder': setVolume((n) => Math.min(1, n + 0.2)); return 'Louder';
      case 'quieter': setVolume((n) => Math.max(0, n - 0.2)); return 'Quieter';
      case 'fullscreen': full(); return 'Full screen';
      case 'next': if (!playNext) return 'Nothing is next'; playNext(); return 'Next';
      case 'skip': {
        if (p.intro && at < p.intro.end) { seek(p.intro.end); return 'Intro skipped'; }
        if (playNext && p.creditsAt !== undefined && at >= p.creditsAt) { playNext(); return 'Next'; }
        return 'This file has no marked intro here';
      }
      case 'audio': {
        const track = find(p.audio, c.language);
        if (track === undefined) return `There is no ${c.language} audio in this file`;
        choose(track, run.subtitle);
        return p.audio[track]?.label ?? '';
      }
      case 'subtitles': {
        if (!c.on) { choose(run.audio, undefined); return 'Subtitles off'; }
        const track = c.language ? find(p.subtitles, c.language) : (find(p.subtitles, 'english') ?? p.subtitles[0]?.index);
        if (track === undefined) return `There are no ${c.language ? `${c.language} ` : ''}subtitles in this file`;
        choose(run.audio, track);
        return p.subtitles.find((t) => t.index === track)?.label ?? '';
      }
    }
  };
  const answered = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tell = (text: string) => {
    const answer = obey(text);
    answerWith(answer.startsWith('Try ') ? `Heard “${text}”. ${answer}` : answer);
  };
  const answerWith = (words: string) => {
    setHeard(words);
    announce(words);
    clearTimeout(answered.current);
    answered.current = setTimeout(() => setHeard(''), 3000);
  };
  const voice = useVoice(tell, answerWith, hears && !ended);
  // The film would talk over the viewer.
  useEffect(() => {
    if (video.current) video.current.muted = muted || voice.state === 'listening';
  }, [muted, voice.state]);
  const shown = drag ?? at;
  const inIntro = p.intro && at >= p.intro.start && at < p.intro.end - 1;
  const credits = playNext && at >= (p.creditsAt ?? p.duration - 30);
  const offered = inIntro ? 'Skip intro is available' : credits ? 'Next is available' : '';
  useEffect(() => announce(offered), [offered]);

  if (ended) return <EndScreen p={p} nextId={nextId} playNext={playNext} close={close} />;
  return (
    <Frame ref={box} className={idle && begun === run.n && !paused && !menu ? 'idle' : ''} onMouseMove={wake} onFocus={wake}>
      <video
        key={run.n} ref={video} src={src} autoPlay onClick={toggle} onDoubleClick={full}
        onLoadedMetadata={(e) => {
          e.currentTarget.volume = volume;
          e.currentTarget.muted = muted;
          if (run.direct && run.from) e.currentTarget.currentTime = run.from;
        }}
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onWaiting={() => setWaiting(true)} onPlaying={() => {
          setWaiting(false);
          // The controls stay until there is something to see, and then as long as after any move. Otherwise those of a
          // video that takes long to start are gone when it does, and a click where they were pauses it.
          setBegun(run.n);
        }}
        onCanPlay={() => setWaiting(false)} onSeeked={() => setWaiting(false)}
        onEnded={() => {
          position.current = p.duration;
          setEnded(true);
        }}
        onError={() => {
          setWaiting(false);
          if (run.direct) start({ direct: false });
          else setFailed(true);
        }}
      />
      {line && <p className="cue">{line}</p>}
      {waiting && !failed && <div className="player-message pass"><Spinner /></div>}
      {failed && <div className="player-message"><p role="alert">{p.cannotConvert ?? 'This video stopped unexpectedly.'}</p><button type="button" className="secondary" onClick={() => start({})}>Try again</button></div>}
      <div className="player-top">
        <IconButton icon="back" label="Back" onClick={close} />
        <div><strong role="heading" aria-level={1}>{p.title}</strong><span className="meta">{p.subtitle}</span></div>
      </div>
      {say !== undefined && (
        <form className="say" onSubmit={(e) => {
          e.preventDefault();
          tell(say);
          setSay(undefined);
        }}>
          <Icon name="spark" fill size={16} />
          <input type="text" autoFocus value={say} onChange={(e) => setSay(e.target.value)} onBlur={() => setSay(undefined)} aria-label="Tell the player what to do" placeholder="Back 30 seconds, subtitles on, next episode…" spellCheck={false}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              setSay(undefined);
            }} />
        </form>
      )}
      {voice.state !== 'off' && <p className="heard">{voice.state === 'listening' ? 'Listening…' : 'One moment…'}</p>}
      {voice.state === 'off' && heard && <p className="heard">{heard}</p>}
      <div className="player-side">
        {inIntro && <button type="button" className="secondary" onClick={() => p.intro && seek(p.intro.end)}>Skip intro</button>}
        {credits && <button type="button" className="primary" onClick={playNext}><Icon name="next" size={18} />Next</button>}
      </div>
      <div className="player-bottom">
        <div className="scrub">
          <span>{clock(shown)}</span>
          <input
            type="range" aria-label="Position" aria-valuetext={`${clock(shown)} of ${clock(p.duration)}`} min={0} max={Math.floor(p.duration)} step={1} value={Math.floor(shown)}
            style={{ '--done': `${(shown / (p.duration || 1)) * 100}%` } as React.CSSProperties}
            onPointerDown={() => (dragging.current = true)}
            onChange={(e) => (dragging.current ? setDrag : moveTo)(Number(e.target.value))}
            onPointerCancel={() => {
              dragging.current = false;
              setDrag(undefined);
            }}
            onPointerUp={(e) => {
              dragging.current = false;
              seek(Number(e.currentTarget.value));
              setDrag(undefined);
              e.currentTarget.blur();
            }}
          />
          <span>-{clock(p.duration - shown)}</span>
        </div>
        <div className="controls">
          <IconButton icon={paused ? 'play' : 'pause'} fill={paused} label={paused ? 'Play' : 'Pause'} onClick={toggle} />
          <IconButton icon="replay" label="Back 10 seconds" onClick={() => nudge(-10)} />
          <IconButton icon="forward" label="Forward 10 seconds" onClick={() => nudge(10)} />
          <IconButton icon={muted || !volume ? 'mute' : 'volume'} label={muted ? 'Unmute' : 'Mute'} onClick={mute} />
          <input type="range" className="volume" aria-label="Volume" aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)} percent`} min={0} max={1} step={0.05} value={muted ? 0 : volume}
            style={{ '--done': `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              setMuted(false);
            }} />
          <span className="spacer" />
          {hears && <VoiceButton voice={voice} size={20} />}
          {playNext && <IconButton icon="next" label="Next" onClick={playNext} />}
          <IconButton icon="captions" on={run.subtitle !== undefined} label="Audio and subtitles" ref={captions} expanded={{ menu: 'dialog', open: menu }} onClick={() => setMenu(!menu)} />
          <IconButton icon="full" label="Full screen" onClick={full} />
        </div>
        {menu && (
          <div ref={lists} className="tracks panel" role="dialog" aria-label="Audio and subtitles" onKeyDown={(e) => {
            within(lists.current, e);
            if (e.key.startsWith('Arrow')) e.stopPropagation();
          }}>
            <TrackList title="Audio" tracks={p.audio} chosen={run.audio} onChoose={(i) => choose(i ?? 0, run.subtitle)} />
            <TrackList title="Subtitles" off tracks={p.subtitles} chosen={run.subtitle} onChoose={(i) => choose(run.audio, i)} />
          </div>
        )}
      </div>
    </Frame>
  );
}

function TrackList({ title, tracks, chosen, off, onChoose }: { title: string; tracks: Track[]; chosen: number | undefined; off?: boolean; onChoose(i: number | undefined): void }) {
  const options: { index: number | undefined; label: string }[] = [...(off ? [{ index: undefined, label: 'Off' }] : []), ...tracks];
  return (
    <div role="radiogroup" aria-label={title}>
      <h3>{title}</h3>
      {options.length ? options.map((t) => (
        <button type="button" role="radio" aria-checked={t.index === chosen} key={t.index ?? 'off'} onClick={() => onChoose(t.index)}>
          <span className="tick">{t.index === chosen && <Icon name="check" size={16} />}</span>{t.label}
        </button>
      )) : <p className="meta">None in this file</p>}
    </div>
  );
}

const WAIT = 10;

/** Starts what comes next after a short wait. Back leaves at any time. */
function EndScreen({ p, nextId, playNext, close }: { p: Playback; nextId: string | undefined; playNext: (() => void) | undefined; close(): void }) {
  const { library, open, play } = useStore();
  const [next, setNext] = useState<Card | undefined>(p.next?.id === nextId ? p.next : undefined);
  const [seconds, setSeconds] = useState(WAIT);
  const [waiting, setWaiting] = useState(true);
  const similar = !nextId;
  useEffect(() => {
    let current = true;
    const found = nextId ? (p.next?.id === nextId ? undefined : api.details(nextId).then((d) => d.card)) : api.after(p.itemId);
    found?.then((card) => current && setNext(card), () => {});
    return () => {
      current = false;
    };
  }, [nextId, p.itemId, p.next]);
  const go = useCallback(() => {
    if (playNext) playNext();
    else if (next) play({ id: next.id });
  }, [playNext, next, play]);
  useEffect(() => {
    if (!next || !waiting) return;
    if (seconds <= 0) return go();
    const t = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(t);
  }, [seconds, waiting, next, go]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack') && close();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [close]);
  const upNext = next && [next.seriesTitle, next.title].filter(Boolean).join(', ');
  useEffect(() => announce(upNext ? `Finished. Up next: ${upNext}. Starts in ${WAIT} seconds` : 'Finished'), [upNext]);
  const card = library.titles.find((c) => c.id === p.itemId) ?? library.titles.find((c) => c.title === p.title);
  const more = card ? related(library.titles, card, 7).filter((c) => c.id !== next?.id && c.id !== next?.seriesId).slice(0, 6) : [];
  return (
    <Frame className="end">
      <div className="end-back"><IconButton icon="back" label="Back" onClick={close} /></div>
      <div className="end-inner">
        <p className="meta"><Icon name="check" size={16} /> Finished</p>
        <h1>{p.title}</h1>
        {p.subtitle && <p className="meta">{p.subtitle}</p>}
        {next && (
          <section className="panel up-next" aria-label="Up next">
            <span className="episode-art"><Art src={next.wide ?? next.poster} width={500} label={next.title} /></span>
            <div>
              <p className="meta" role="timer">{waiting ? `Starts in ${seconds} s` : 'Up next'}</p>
              <h2>{next.seriesTitle && similar ? next.seriesTitle : next.title}</h2>
              <p className="meta">{next.seriesTitle && similar ? facts(episodeCode(next), next.title, runtime(next.duration)) : facts(next.seriesTitle, episodeCode(next), next.type === 'Movie' && next.year, runtime(next.duration))}</p>
              {similar && <p className="why"><Spark />{p.subtitle ? `No episodes left. This show is like ${p.title}` : `Like ${p.title}`}</p>}
              <div className="actions">
                <button type="button" className="primary" autoFocus onClick={go}><Icon name="play" fill size={18} />Play now</button>
                {waiting && <button type="button" className="secondary" onClick={() => {
                  setWaiting(false);
                  announce('It will not start by itself');
                }}>Don't start</button>}
              </div>
            </div>
          </section>
        )}
        {more.length > 0 && <><h2>In the same genres</h2><div className="grid">{more.map((c) => <TitleCard key={c.id} card={c} onClick={() => {
          close();
          open(c);
        }} />)}</div></>}
      </div>
    </Frame>
  );
}
