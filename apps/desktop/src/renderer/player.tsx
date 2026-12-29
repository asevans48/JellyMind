import { useCallback, useEffect, useRef, useState } from 'react';
import { clock, episodeCode, facts, readControl, related, runtime, type Card, type Cue } from '@jellymind/app-logic';
import type { Playback, Track } from '../api.ts';
import { api, message } from './bridge.ts';
import { Art, IconButton, Spark, TitleCard } from './cards.tsx';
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
  if (problem) return <div className="player"><div className="player-message"><p role="alert">{problem}</p><button type="button" className="secondary" onClick={close}>Back</button></div></div>;
  if (!playback) return <div className="player"><div className="player-message"><span className="spinner" /></div></div>;
  return <Screen key={playback.key} p={playback} request={request} close={close} hears={hears} more={more} />;
}

function Screen({ p, request, close, hears, more }: { p: Playback; request: PlayRequest; close(): void; hears: boolean; more: More }) {
  const { play, toast } = useStore();
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState<Run>({ n: 1, from: p.startAt, direct: p.direct, audio: 0, subtitle: undefined });
  const [at, setAt] = useState(p.startAt);
  const [drag, setDrag] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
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
  const nudge = useCallback((by: number) => {
    const target = Math.max(0, Math.min(position.current + by, p.duration - 1));
    position.current = target;
    setAt(target);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = undefined;
      seek(target);
    }, 250);
  }, [p.duration, seek]);
  const toggle = useCallback(() => {
    const v = video.current;
    if (v) void (v.paused ? v.play().catch(() => {}) : v.pause());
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
      const all = c?.lineup ?? [];
      const next = all.slice(all.findIndex((e) => e.id === p.itemId && e.round === channel.round) + 1).map(({ id, round }) => ({ id, round }));
      more(asked.current, next);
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
  }, [wake]);

  useEffect(() => {
    const keys: Record<string, () => void> = {
      ' ': toggle, k: toggle, ArrowLeft: () => nudge(-10), ArrowRight: () => nudge(10), f: full, m: () => setMuted((m) => !m),
      ArrowUp: () => setVolume((v) => Math.min(1, v + 0.1)), ArrowDown: () => setVolume((v) => Math.max(0, v - 0.1)),
      '/': () => setSay(''), Escape: () => (menu ? setMenu(false) : close()),
    };
    const onKey = (e: KeyboardEvent) => {
      const action = keys[e.key];
      const onButton = e.target instanceof HTMLButtonElement && e.key === ' ';
      if (!action || e.metaKey || e.ctrlKey || onButton || ended || (e.target instanceof HTMLInputElement && e.target.type === 'text')) return;
      e.preventDefault();
      wake();
      action();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [toggle, nudge, full, close, wake, menu, ended]);

  const next = following(request, p);
  const nextId = next?.id;
  const playNext = next ? () => play(next) : undefined;
  const src = run.direct ? `${p.base}/src/${p.key}` : `${p.base}/play/${p.key}?t=${run.from.toFixed(3)}&a=${run.audio}&n=${run.n}${run.subtitle === undefined ? '' : `&s=${run.subtitle}`}`;
  const choose = (audio: number, subtitle: number | undefined) => {
    setMenu(false);
    // Only the first audio track without subtitles can be played from the file as it is.
    start({ audio, subtitle, direct: p.direct && audio === 0 && subtitle === undefined });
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
    setHeard(answer.startsWith('Try ') ? `Heard “${text}”. ${answer}` : answer);
    clearTimeout(answered.current);
    answered.current = setTimeout(() => setHeard(''), 3000);
  };
  const voice = useVoice(tell, (problem) => {
    setHeard(problem);
    clearTimeout(answered.current);
    answered.current = setTimeout(() => setHeard(''), 3000);
  }, hears && !ended);
  // The film would talk over the viewer.
  useEffect(() => {
    if (video.current) video.current.muted = muted || voice.state === 'listening';
  }, [muted, voice.state]);
  const shown = drag ?? at;
  const inIntro = p.intro && at >= p.intro.start && at < p.intro.end - 1;
  const credits = playNext && at >= (p.creditsAt ?? p.duration - 30);

  if (ended) return <EndScreen p={p} nextId={nextId} playNext={playNext} close={close} />;
  return (
    <div ref={box} className={`player${idle && !paused && !menu ? ' idle' : ''}`} onMouseMove={wake}>
      <video
        key={run.n} ref={video} src={src} autoPlay onClick={toggle} onDoubleClick={full}
        onLoadedMetadata={(e) => {
          e.currentTarget.volume = volume;
          e.currentTarget.muted = muted;
          if (run.direct && run.from) e.currentTarget.currentTime = run.from;
        }}
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onWaiting={() => setWaiting(true)} onPlaying={() => setWaiting(false)}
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
      {waiting && !failed && <div className="player-message pass"><span className="spinner" /></div>}
      {failed && <div className="player-message"><p role="alert">This video stopped unexpectedly.</p><button type="button" className="secondary" onClick={() => start({})}>Try again</button></div>}
      <div className="player-top">
        <IconButton icon="back" label="Back" onClick={close} />
        <div><strong>{p.title}</strong><span className="meta">{p.subtitle}</span></div>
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
      {voice.state !== 'off' && <p className="heard" role="status">{voice.state === 'listening' ? 'Listening…' : 'One moment…'}</p>}
      {voice.state === 'off' && heard && <p className="heard" role="status">{heard}</p>}
      <div className="player-side">
        {inIntro && <button type="button" className="secondary" onClick={() => p.intro && seek(p.intro.end)}>Skip intro</button>}
        {credits && <button type="button" className="primary" onClick={playNext}><Icon name="next" size={18} />Next</button>}
      </div>
      <div className="player-bottom">
        <div className="scrub">
          <span>{clock(shown)}</span>
          <input
            type="range" aria-label="Position" aria-valuetext={clock(shown)} min={0} max={Math.floor(p.duration)} step={1} value={Math.floor(shown)}
            style={{ '--done': `${(shown / (p.duration || 1)) * 100}%` } as React.CSSProperties}
            onChange={(e) => setDrag(Number(e.target.value))}
            onPointerUp={(e) => {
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
          <IconButton icon={muted || !volume ? 'mute' : 'volume'} label={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)} />
          <input type="range" className="volume" aria-label="Volume" min={0} max={1} step={0.05} value={muted ? 0 : volume}
            style={{ '--done': `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              setMuted(false);
            }} />
          <span className="spacer" />
          {hears && <VoiceButton voice={voice} size={20} />}
          {playNext && <IconButton icon="next" label="Next" onClick={playNext} />}
          <IconButton icon="captions" on={run.subtitle !== undefined} label="Audio and subtitles" onClick={() => setMenu(!menu)} />
          <IconButton icon="full" label="Full screen" onClick={full} />
        </div>
        {menu && (
          <div className="tracks panel" role="dialog" aria-label="Audio and subtitles">
            <TrackList title="Audio" tracks={p.audio} chosen={run.audio} onChoose={(i) => choose(i ?? 0, run.subtitle)} />
            <TrackList title="Subtitles" off tracks={p.subtitles} chosen={run.subtitle} onChoose={(i) => choose(run.audio, i)} />
          </div>
        )}
      </div>
    </div>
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
  const card = library.titles.find((c) => c.id === p.itemId) ?? library.titles.find((c) => c.title === p.title);
  const more = card ? related(library.titles, card, 7).filter((c) => c.id !== next?.id && c.id !== next?.seriesId).slice(0, 6) : [];
  return (
    <div className="player end">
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
                {waiting && <button type="button" className="secondary" onClick={() => setWaiting(false)}>Don't start</button>}
              </div>
            </div>
          </section>
        )}
        {more.length > 0 && <><h2>In the same genres</h2><div className="grid">{more.map((c) => <TitleCard key={c.id} card={c} onClick={() => {
          close();
          open(c);
        }} />)}</div></>}
      </div>
    </div>
  );
}
