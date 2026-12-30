import { useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTVEventHandler } from '@amazon-devices/react-native-kepler';
import { KeplerVideoSurfaceView } from '@amazon-devices/react-native-w3cmedia';
import { clock, episodeCode, facts, runtime } from '@jellymind/app-logic';
import type { OnAir } from '../logic/film.ts';
import { nextLabel, sentences, toSay } from '../logic/spoken.ts';
import { Player, type Key, type Menu, type PlayerState } from '../logic/player.ts';
import { Icon, type IconName } from './icons.tsx';
import { Art, Backdrop, useDesk } from './parts.tsx';
import { color, safe, screen, type } from './theme.ts';
import { announce } from './speaker.tsx';
import { showOn } from './video.ts';

/** Vega's names for the keys. The play key of every remote so far arrives as "play", whether it plays or pauses. */
const KEYS: Record<string, Key> = {
  left: 'left', right: 'right', up: 'up', down: 'down', select: 'select', play: 'play', pause: 'play', playpause: 'play', play_pause: 'play', skip_backward: 'back', skip_forward: 'ahead',
};

/** Changes come in twos and threes. What there is to say is told once they are through. */
const SETTLED_MS = 150;
/** Says what happens in the player. */
function useSaid(player: Player): void {
  useEffect(() => {
    let last: PlayerState | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = player.subscribe(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        const now = player.state();
        const text = toSay(last, now);
        last = now;
        if (text) announce(text, now.phase === 'failed');
      }, SETTLED_MS);
    });
    return () => {
      end();
      clearTimeout(timer);
    };
  }, [player]);
}

/**
 * The whole screen. Nothing on it takes Vega's own focus: Left and Right move through the film most of the time, so the
 * player's logic says what the viewer stands on, and this only draws it.
 */
export function PlayerScreen({ id, fromStart, on, handle, closed }: { id: string; fromStart: boolean; on?: OnAir | undefined; handle: RefObject<Player | undefined>; closed(): void }) {
  const { viewer } = useDesk();
  const surface = useMemo(() => {
    let resolve: (made: string) => void = () => {};
    const promise = new Promise<string>((r) => (resolve = r));
    return { promise, resolve: (made: string) => resolve(made) };
  }, []);
  const player = useMemo(() => new Player((title, over, channel) => viewer.film(title, over, channel), showOn(surface.promise)), [viewer, surface]);
  const s = useSyncExternalStore(player.subscribe, player.state);
  useSaid(player);
  const leave = useRef(closed);
  leave.current = closed;
  useEffect(() => {
    handle.current = player;
    void player.start(id, fromStart, on);
    return () => {
      handle.current = undefined;
      void player.close();
    };
  }, [player, id, fromStart, on, handle]);
  useEffect(() => {
    if (s.phase === 'closed') leave.current();
  }, [s.phase]);
  useTVEventHandler(({ eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number }) => {
    const key = KEYS[eventType];
    if (!key) return;
    if (eventKeyAction === 1) player.released();
    else player.key(key);
  });
  return (
    <View style={styles.all}>
      {/* A screen reader follows the television's own focus, so that has to be somewhere. What happens is announced: said here too, it would be heard twice. */}
      <Pressable hasTVPreferredFocus role="button" aria-label={sentences('Player', s.title)} accessibilityHint="Left and right move through the video. Up and down go to its buttons" style={StyleSheet.absoluteFill}><View /></Pressable>
      <KeplerVideoSurfaceView style={StyleSheet.absoluteFill} scalingmode="fit" onSurfaceViewCreated={(made: string) => surface.resolve(made)} />
      {s.phase === 'failed' ? <Failed s={s} /> : s.phase === 'ended' ? <Ended s={s} /> : (
        <>
          {(s.phase === 'opening' || s.waiting) && <Waiting s={s} />}
          {s.offer && !s.menu && <View style={[styles.offer, !s.controls && styles.low]}><Choice on={s.spot === 'skip'} primary icon="next" label={s.offer === 'intro' ? 'Skip intro' : nextLabel(s)} /></View>}
          {s.controls && !s.menu && <Controls s={s} />}
          {s.menu && <Tracks menu={s.menu} />}
        </>
      )}
    </View>
  );
}

/** Looks like a button of the pages, and has the ring when the viewer stands on it. */
const Choice = ({ on, icon, label, primary = false }: { on: boolean; icon?: IconName; label: string; primary?: boolean }) => {
  const ink = primary ? color.onPrimary : color.text;
  return (
    <View style={[styles.choice, primary && styles.primary]}>
      {icon && <Icon name={icon} size={16} color={ink} fill={icon === 'play' || icon === 'next'} />}
      <Text style={[type.title, { color: ink }]}>{label}</Text>
      {on && <View style={styles.ring} />}
    </View>
  );
};

const Waiting = ({ s }: { s: PlayerState }) => (
  <View style={styles.middle}>
    <ActivityIndicator size="large" color={color.primary} />
    {s.phase === 'opening' && s.title !== '' && <><Text style={[type.large, styles.centred]} numberOfLines={2}>{s.title}</Text><Text style={type.body} numberOfLines={1}>{s.subtitle}</Text></>}
  </View>
);

function Controls({ s }: { s: PlayerState }) {
  const done = s.duration > 0 ? Math.min(1, s.at / s.duration) : 0;
  return (
    <>
      <View style={styles.top}>
        <Text style={type.large} numberOfLines={1}>{s.title}</Text>
        {(s.subtitle !== '' || s.channel) && <Text style={[type.body, { color: color.text }]} numberOfLines={1}>{facts(s.subtitle, s.channel && `On ${s.channel}`)}</Text>}
      </View>
      <View style={styles.bottom}>
        <View style={styles.line}>
          <Icon name={s.paused ? 'play' : 'pause'} size={20} color={color.text} fill={s.paused} />
          <Text style={[type.title, styles.time]}>{clock(s.at)}</Text>
          <View style={styles.bar}>
            <View style={[styles.track, s.spot === 'bar' && styles.thick]}><View style={[styles.done, { width: `${done * 100}%` }]} /></View>
            {s.spot === 'bar' && <View style={[styles.knob, { left: `${done * 100}%` }]} />}
          </View>
          <Text style={[type.title, styles.time, styles.end]}>{`-${clock(s.duration - s.at)}`}</Text>
        </View>
        {s.buttons.length > 0 && (
          <View style={styles.buttons}>
            {s.buttons.map((b) => (b === 'tracks' ? <Choice key={b} on={s.spot === b} icon="captions" label="Sound and subtitles" /> : <Choice key={b} on={s.spot === b} icon="next" label={nextLabel(s)} />))}
          </View>
        )}
      </View>
    </>
  );
}

/** How many fit. A film can have dozens of subtitles. */
const LINES = 8;
const Tracks = ({ menu }: { menu: Menu }) => (
  <View style={styles.menu}>
    {menu.columns.map(({ title, tracks }, c) => {
      const at = menu.at[c] ?? 0;
      const from = Math.max(0, Math.min(at - LINES / 2, tracks.length - LINES));
      return (
        <View key={title} style={styles.column}>
          <Text style={[type.medium, styles.columnTitle]}>{title}</Text>
          {tracks.slice(from, from + LINES).map((t, i) => (
            <View key={t.index ?? 'off'} style={styles.option}>
              <View style={styles.tick}>{t.chosen && <Icon name="check" size={16} color={color.primary} />}</View>
              <Text style={[type.title, styles.optionText, t.chosen && { color: color.primary }]} numberOfLines={1}>{t.label}</Text>
              {c === menu.column && from + i === at && <View style={styles.ring} />}
            </View>
          ))}
          {tracks.length > LINES && <Text style={[type.small, styles.count]}>{`${at + 1} of ${tracks.length}`}</Text>}
        </View>
      );
    })}
  </View>
);

const Failed = ({ s }: { s: PlayerState }) => (
  <View style={[styles.middle, styles.solid]}>
    {s.title !== '' && <Text style={type.large} numberOfLines={1}>{facts(s.title, s.subtitle)}</Text>}
    <Text style={[type.body, styles.problem]}>{s.problem}</Text>
    <View style={styles.answers}>
      {s.mayRetry && <Choice on={s.spot === 'yes'} primary label="Try again" />}
      <Choice on={s.spot === 'no'} label="Back" />
    </View>
  </View>
);

function Ended({ s }: { s: PlayerState }) {
  const { next, alike, seconds } = s;
  if (!next) return <View style={[styles.middle, styles.solid]}><ActivityIndicator size="large" color={color.primary} /></View>;
  const show = alike && next.seriesTitle;
  const line = show ? facts(episodeCode(next), next.title, runtime(next.duration)) : facts(next.seriesTitle, episodeCode(next), next.type === 'Movie' && next.year, runtime(next.duration));
  return (
    <View style={[StyleSheet.absoluteFill, styles.solid]}>
      <Backdrop art={next.wide} />
      <View style={styles.ended}>
        <Text style={type.body} numberOfLines={1}>{`Finished: ${facts(s.title, s.subtitle)}`}</Text>
        <View style={styles.upNext}>
          <Art art={next.wide ?? next.poster} width={256} label={next.title} style={styles.still} />
          <View style={styles.about}>
            <Text style={[type.title, { color: color.primary }]}>{facts(s.channel ? `Next on ${s.channel}` : seconds === undefined && 'Up next', seconds !== undefined && `Starts in ${seconds} s`)}</Text>
            <Text style={type.large} numberOfLines={2}>{show ? next.seriesTitle : next.title}</Text>
            <Text style={type.body} numberOfLines={1}>{line}</Text>
            {alike && <View style={styles.why}><Icon name="spark" size={14} color={color.secondary} fill /><Text style={[type.small, { color: color.secondary }]} numberOfLines={2}>{s.subtitle ? `No episodes left. This show is like ${s.title}` : `Like ${s.title}`}</Text></View>}
          </View>
        </View>
        <View style={styles.answers}>
          <Choice on={s.spot === 'yes'} primary icon="play" label="Play now" />
          <Choice on={s.spot === 'no'} label={seconds === undefined ? 'Back' : "Don't start"} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  all: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  solid: { backgroundColor: color.background },
  middle: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 150 },
  centred: { textAlign: 'center' },
  problem: { textAlign: 'center', color: color.text, maxWidth: 560 },
  answers: { flexDirection: 'row', gap: 14, marginTop: 14 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingHorizontal: 16, borderRadius: 8, backgroundColor: color.overlay },
  primary: { backgroundColor: color.primary },
  ring: { position: 'absolute', left: -4, right: -4, top: -4, bottom: -4, borderWidth: 2, borderRadius: 12, borderColor: color.primary },
  top: { position: 'absolute', left: 0, right: 0, top: 0, paddingHorizontal: safe.x, paddingTop: safe.y, paddingBottom: 14, gap: 3, backgroundColor: '#0A0C10CC' },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: safe.x, paddingTop: 16, paddingBottom: safe.y + 4, gap: 14, backgroundColor: '#0A0C10CC' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 22 },
  time: { width: 58, fontVariant: ['tabular-nums'] },
  end: { textAlign: 'right' },
  bar: { flex: 1, height: 22, justifyContent: 'center' },
  track: { height: 4, borderRadius: 4, backgroundColor: '#FFFFFF4D', overflow: 'hidden' },
  thick: { height: 7 },
  done: { height: '100%', backgroundColor: color.primary },
  knob: { position: 'absolute', width: 16, height: 16, marginLeft: -8, borderRadius: 8, backgroundColor: color.text },
  buttons: { flexDirection: 'row', gap: 14 },
  offer: { position: 'absolute', right: safe.x, bottom: 136 },
  low: { bottom: safe.y + 12 },
  menu: { position: 'absolute', right: safe.x, bottom: safe.y + 8, flexDirection: 'row', gap: 20, padding: 18, borderRadius: 14, backgroundColor: '#12151CF2', borderWidth: 1, borderColor: color.outline },
  column: { width: 250, gap: 5 },
  columnTitle: { marginBottom: 6 },
  option: { height: 32, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  optionText: { flex: 1 },
  tick: { width: 18 },
  count: { color: color.muted, paddingLeft: 32 },
  ended: { position: 'absolute', left: safe.x + 24, width: screen.width - 2 * safe.x - 48, top: 0, bottom: 0, justifyContent: 'center', gap: 16 },
  upNext: { flexDirection: 'row', gap: 22, alignItems: 'center' },
  still: { width: 256, height: 144 },
  about: { flex: 1, gap: 6 },
  why: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
