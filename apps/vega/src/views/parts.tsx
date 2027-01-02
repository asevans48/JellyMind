import { createContext, memo, useContext, useState, type ReactNode, type Ref } from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from '@amazon-devices/react-native-svg';
import { progress, type Card, type ListCard } from '@jellymind/app-logic';
import { aloud, spokenCard, withPlace } from '../logic/spoken.ts';
import { caption } from '../logic/title.ts';
import type { OnAir } from '../logic/film.ts';
import type { Viewer } from '../logic/viewer.ts';
import { Icon, type IconName } from './icons.tsx';
import { Focusable } from './remote.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, ROOM, type } from './theme.ts';

export type Page =
  /** `id` can be an episode, which then has a page of its own. */
  | { name: 'title'; id: string } | { name: 'list'; id: string }
  /** Its rating, and what else one seldom needs. */
  | { name: 'more'; id: string }
  /** Everything in a row of Home or of My list. */
  | { name: 'row'; id: string }
  /** The guide, with the focus on that channel. */
  | { name: 'channels'; id?: string }
  /** Renames or deletes one of the viewer's own. */
  | { name: 'channel'; id: string }
  /** Changes what is on one of them, or makes a new one from rules. */
  | { name: 'edit-channel'; id?: string }
  /** What was watched or started, and the question before a title is taken out of it. */
  | { name: 'history' } | { name: 'forget'; id: string }
  | { name: 'search' } | { name: 'mine' } | { name: 'account' };
export interface Desk {
  viewer: Viewer;
  go(view: Page): void;
  /** Back to the page before this one. */
  leave(): void;
  /** To this page, with nothing behind it but Home. */
  turnTo(view: Page): void;
  open(card: Card): void;
  /** Plays a title. For a show, the episode that is next. */
  play(id: string, fromStart?: boolean, on?: OnAir): void;
  say(text: string): void;
  /** Saves something, and says what came of it. */
  attempt(work: () => Promise<void>, done: string): void;
}
export const DeskContext = createContext<Desk | undefined>(undefined);
export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error('No viewer');
  return desk;
}

/** Two pixels for each unit, on every television so far. */
const PIXELS = 2;

/** A picture from Jellyfin, or the title where there is none. One that failed is not asked for again: Vega would ask without end. */
export const Art = memo(function Art({ art, width, label, style }: { art: string | undefined; width: number; label: string; style?: StyleProp<ViewStyle> }) {
  const { viewer } = useDesk();
  const [failed, setFailed] = useState<string>();
  const uri = viewer.picture(art, width * PIXELS);
  return (
    <View style={[styles.art, style]}>
      {uri && failed !== uri ? <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} onError={() => setFailed(uri)} />
        : <Text style={[type.small, styles.noArt]} numberOfLines={4}>{label}</Text>}
    </View>
  );
});

const Bar = ({ value }: { value: number }) => (value > 0 ? <View style={styles.bar}><View style={[styles.done, { width: `${Math.round(value * 100)}%` }]} /></View> : null);
export const Progress = ({ value, style }: { value: number; style?: StyleProp<ViewStyle> }) => <View style={[styles.track, style]}><View style={[styles.done, { width: `${Math.round(value * 100)}%` }]} /></View>;

export const POSTER = { width: 104, height: 156 };
export const WIDE = { width: 208, height: 117 };

/** `where` says how far along its row a card is, for those who do not see that. `opens` is for one that does not do the usual. */
export interface CardProps { card: Card; where?: string | undefined; opens?: boolean | undefined; onPress(): void; onFocus?: (() => void) | undefined; first?: boolean | undefined; handle?: Ref<{ focus(): void }> | undefined }
export const PosterCard = memo(function PosterCard({ card, where, hint = 'Opens its page', onPress, onFocus, first, handle }: CardProps & { hint?: string | undefined }) {
  return (
    <Focusable grows label={withPlace(spokenCard(card), where)} hint={hint} onPress={onPress} onFocus={onFocus} first={first} handle={handle}>
      <Art art={card.poster ?? card.wide} width={POSTER.width} label={card.title} style={POSTER} />
      {card.played && <View style={styles.seen}><Icon name="check" size={12} color={color.text} /></View>}
      <Bar value={progress(card)} />
    </Focusable>
  );
});
export const WideCard = memo(function WideCard({ card, where, opens = false, onPress, onFocus, first, handle, title, line }: CardProps & { title?: string; line?: string | undefined }) {
  return (
    <View style={{ width: WIDE.width }}>
      <Focusable grows label={withPlace(spokenCard(card), where)} hint={opens || card.type === 'Series' ? 'Opens its page' : 'Plays it. The menu button opens its page'} onPress={onPress} onFocus={onFocus} first={first} handle={handle}>
        <Art art={card.wide ?? card.poster} width={WIDE.width} label={card.title} style={WIDE} />
        {card.played && <View style={styles.seen}><Icon name="check" size={12} color={color.text} /></View>}
        <Bar value={progress(card)} />
      </Focusable>
      <Text style={[type.title, styles.under]} numberOfLines={1}>{title ?? card.seriesTitle ?? card.title}</Text>
      <Text style={type.small} numberOfLines={1}>{line ?? caption(card, Date.now())}</Text>
    </View>
  );
});
export const titlesOf = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'title' : 'titles'}`;
export const titles = (list: ListCard) => titlesOf(list.items.length);
export const ListTile = memo(function ListTile({ list, where, onPress, onFocus, first, handle }: { list: ListCard } & Omit<CardProps, 'card'>) {
  const art = list.art.slice(0, 4);
  return (
    <View style={{ width: WIDE.width }}>
      <Focusable grows label={withPlace(`${list.title}, ${list.kind}, ${titles(list)}`, where)} hint="Opens it" onPress={onPress} onFocus={onFocus} first={first} handle={handle}>
        <View style={[styles.art, WIDE, styles.collage]}>{art.map((a) => <Art key={a} art={a} width={WIDE.width / art.length} label="" style={styles.piece} />)}</View>
      </Focusable>
      <Text style={[type.title, styles.under]} numberOfLines={1}>{list.title}</Text>
      <Text style={type.small} numberOfLines={1}>{titles(list)}</Text>
    </View>
  );
});

/** The last of a row that goes on elsewhere. */
export const AllTile = ({ size, count, of, ...rest }: { of: string; size: { width: number; height: number }; count: number } & Omit<CardProps, 'card' | 'where' | 'opens'>) => (
  <Focusable grows label={`See all ${count} of ${of}`} {...rest} style={[styles.all, size]}>
    <Text style={[type.title, styles.centred]}>See all</Text>
    <Text style={[type.small, styles.centred]}>{count.toLocaleString()}</Text>
  </Focusable>
);

export interface ButtonProps { icon?: IconName; label: string; /** For a screen reader, where the label alone does not say enough. */ spoken?: string | undefined; hint?: string | undefined; about?: string | undefined; chosen?: boolean | undefined; primary?: boolean; on?: boolean; first?: boolean | undefined; onPress(): void; onFocus?: (() => void) | undefined }
export const Button = ({ icon, label, spoken = aloud(label), hint, about, chosen, primary = false, on = false, first, onPress, onFocus }: ButtonProps) => {
  const ink = primary ? color.onPrimary : on ? color.primary : color.text;
  return (
    <Focusable label={spoken} hint={hint} about={about} chosen={chosen} first={first} onPress={onPress} onFocus={onFocus} style={[styles.button, primary && styles.primary]}>
      <View style={styles.inButton}>
        {icon && <Icon name={icon} size={16} color={ink} fill={icon === 'play' || (icon === 'heart' && on)} />}
        <Text style={[type.title, { color: ink }]}>{label}</Text>
      </View>
    </Focusable>
  );
};
/** The two toggles on Home and on a title's page. */
export function Keep({ card, onFocus }: { card: Card; onFocus?: () => void }) {
  const { viewer, attempt } = useDesk();
  return (
    <>
      <Button icon={card.favourite ? 'heart' : 'plus'} on={card.favourite} label={card.favourite ? 'On my list' : 'My list'} spoken={card.favourite ? 'On my list' : 'Not on my list'} hint={card.favourite ? 'Takes it off' : 'Adds it'} onFocus={onFocus}
        onPress={() => attempt(() => viewer.setFavourite(card.id, !card.favourite), card.favourite ? `${card.title} removed from your list` : `${card.title} added to your list`)} />
      <Button icon={card.later ? 'check' : 'plus'} on={!!card.later} label="Watch later" spoken={card.later ? 'In Watch later' : 'Watch later'} hint={card.later ? 'Takes it out' : 'Puts it in the queue'} onFocus={onFocus}
        onPress={() => attempt(() => viewer.setLater(card.id, !card.later), card.later ? `${card.title} removed from Watch later` : `${card.title} added to Watch later`)} />
    </>
  );
}

const BEHIND = { width: 720, height: 405 };
/** Vega draws no gradients of its own, so these are a drawing over the picture. */
const Shade = memo(function Shade() {
  return (
    <Svg style={StyleSheet.absoluteFill} width={BEHIND.width} height={BEHIND.height}>
      <Defs>
        <LinearGradient id="left" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={color.background} stopOpacity={1} />
          <Stop offset="0.3" stopColor={color.background} stopOpacity={0.82} />
          <Stop offset="0.7" stopColor={color.background} stopOpacity={0.3} />
          <Stop offset="1" stopColor={color.background} stopOpacity={0} />
        </LinearGradient>
        <LinearGradient id="below" x1="0" y1="1" x2="0" y2="0">
          <Stop offset="0" stopColor={color.background} stopOpacity={1} />
          <Stop offset="0.35" stopColor={color.background} stopOpacity={0.7} />
          <Stop offset="0.8" stopColor={color.background} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect width={BEHIND.width} height={BEHIND.height} fill="url(#left)" />
      <Rect width={BEHIND.width} height={BEHIND.height} fill="url(#below)" />
    </Svg>
  );
});
/** The picture behind a page, dark where the text stands. */
export const Backdrop = ({ art }: { art: string | undefined }) => {
  const { viewer } = useDesk();
  const [failed, setFailed] = useState<string>();
  const uri = viewer.picture(art, 1920);
  return (
    <View pointerEvents="none" style={styles.backdrop}>
      {uri && failed !== uri && <Image key={uri} source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} onError={() => setFailed(uri)} />}
      <Shade />
    </View>
  );
};
export const Heading = ({ title, reason, ai = false }: { title: string; reason?: string | undefined; ai?: boolean }) => (
  <View style={styles.heading}>
    {ai && <Icon name="spark" size={14} color={color.secondary} fill />}
    <Text style={type.medium} numberOfLines={1}>{title}</Text>
    {reason && <Text style={[type.small, styles.reason]} numberOfLines={1}>{reason}</Text>}
  </View>
);
/** In place of a page. Nothing on it can have the focus, so it is announced. */
export const Message = ({ children }: { children: ReactNode }) => {
  // What is only passing is not worth a word.
  useAnnounced(typeof children === 'string' && !children.endsWith('…') ? children : undefined);
  return <View style={styles.message}><Text style={[type.body, styles.centred]}>{children}</Text></View>;
};
/** The same with somewhere to go, for a page that would leave the viewer without anything to stand on. */
export const Nothing = ({ text, children }: { text: string; children?: ReactNode }) => {
  const { go } = useDesk();
  return (
    <View style={[styles.message, styles.nothing]}>
      <Text style={[type.body, styles.centred]}>{text}</Text>
      <Button first icon="search" label="Search your library" about={text} onPress={() => go({ name: 'search' })} />
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  art: { backgroundColor: color.surface, borderRadius: 8, overflow: 'hidden', justifyContent: 'center' },
  noArt: { textAlign: 'center', padding: 6, color: color.soft },
  all: { borderRadius: 8, backgroundColor: color.raised, justifyContent: 'center', gap: 3 },
  bar: { position: 'absolute', left: 6, right: 6, bottom: 6, height: 4, borderRadius: 2, backgroundColor: '#000A', overflow: 'hidden' },
  track: { height: 4, borderRadius: 2, backgroundColor: color.outline, overflow: 'hidden' },
  done: { height: 4, backgroundColor: color.primary },
  seen: { position: 'absolute', right: 6, top: 6, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0A0C10CC' },
  under: { marginTop: 9 },
  collage: { flexDirection: 'row' },
  piece: { flex: 1, height: '100%', borderRadius: 0 },
  button: { height: 36, borderRadius: 8, backgroundColor: color.overlay, justifyContent: 'center' },
  primary: { backgroundColor: color.primary },
  inButton: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 16 },
  backdrop: { position: 'absolute', right: 0, top: 0, ...BEHIND },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 24, paddingLeft: ROOM, paddingRight: 48 },
  reason: { flexShrink: 1, color: color.muted, marginTop: 2 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 160 },
  nothing: { gap: 18 },
  centred: { textAlign: 'center' },
});
