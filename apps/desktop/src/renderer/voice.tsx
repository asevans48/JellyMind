import { useCallback, useEffect, useRef, useState } from 'react';
import { Listening } from '@jellymind/app-logic';
import { api, message } from './bridge.ts';
import { Icon } from './icons.tsx';
import { play } from './sounds.ts';

export type VoiceState = 'off' | 'listening' | 'reading';
export interface Voice { state: VoiceState; level: number; toggle(): void }

/** Held longer than this, V works like a walkie-talkie key. A tap listens until the speaker stops. */
const HOLD_MS = 400;

/** Listens when asked, and hands over what was said. The microphone is only open while listening. `on` is false where it should do nothing. */
export function useVoice(heard: (text: string) => void, problem: (text: string) => void, on: boolean): Voice {
  const [state, setState] = useState<VoiceState>('off');
  const [level, setLevel] = useState(0);
  const session = useRef<{ finish(use: boolean): void }>(undefined);
  const say = useRef({ heard, problem });
  say.current = { heard, problem };

  const start = useCallback(async () => {
    if (session.current) return;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let over = false;
    let opened = false;
    const listening = new Listening();
    const close = () => {
      stream?.getTracks().forEach((t) => t.stop());
      void context?.close();
      setLevel(0);
    };
    const mine = {
      finish: (use: boolean) => {
        if (over) return;
        over = true;
        close();
        session.current = undefined;
        if (opened) void play('closed');
        if (!use || !listening.heardAnything) {
          setState('off');
          if (use) say.current.problem('Nothing was heard');
          return;
        }
        setState('reading');
        api.hear(listening.pcm()).then((text) => {
          if (text) say.current.heard(text);
          else say.current.problem('That was not clear. Try again');
        }, (e: unknown) => say.current.problem(message(e))).finally(() => setState((s) => (s === 'reading' ? 'off' : s)));
      },
    };
    session.current = mine;
    setState('listening');
    try {
      await api.microphone();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      context = new AudioContext({ sampleRate: 16_000 });
      await context.audioWorklet.addModule('/microphone.js');
      if (over) return close();
      opened = true;
      // Nothing is listened to until it is over, or the sound would be taken for speech.
      await play('open');
      if (over) return close();
      const node = new AudioWorkletNode(context, 'microphone', { numberOfOutputs: 0 });
      node.port.addEventListener('message', ({ data }: MessageEvent<Float32Array>) => {
        if (over) return;
        const { level: loud, done } = listening.add(data);
        setLevel(loud);
        if (done) mine.finish(true);
      });
      node.port.start();
      context.createMediaStreamSource(stream).connect(node);
    } catch (e) {
      mine.finish(false);
      close();
      say.current.problem(e instanceof DOMException ? 'No microphone could be used' : message(e));
    }
  }, []);
  const toggle = useCallback(() => (session.current ? session.current.finish(true) : void start()), [start]);

  useEffect(() => {
    if (!on) return;
    let since = 0;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && session.current) {
        e.stopImmediatePropagation();
        return session.current.finish(false);
      }
      if (e.key.toLowerCase() !== 'v' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLInputElement && e.target.type !== 'range')) return;
      e.preventDefault();
      if (session.current) return session.current.finish(true);
      since = Date.now();
      void start();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'v' && since && Date.now() - since > HOLD_MS) session.current?.finish(true);
      if (e.key.toLowerCase() === 'v') since = 0;
    };
    // First in line, so Escape closes the microphone and nothing else.
    addEventListener('keydown', down, true);
    addEventListener('keyup', up, true);
    return () => {
      removeEventListener('keydown', down, true);
      removeEventListener('keyup', up, true);
      session.current?.finish(false);
    };
  }, [on, start]);
  return { state, level, toggle };
}

export const VoiceButton = ({ voice, size = 18 }: { voice: Voice; size?: number }) => (
  <button type="button" className={`voice ${voice.state}`} aria-label={voice.state === 'listening' ? 'Stop listening' : 'Speak'}
    title="Speak (V)" disabled={voice.state === 'reading'} style={{ '--level': voice.level } as React.CSSProperties} onMouseDown={(e) => e.preventDefault()} onClick={voice.toggle}>
    <Icon name="mic" size={size} />
  </button>
);
