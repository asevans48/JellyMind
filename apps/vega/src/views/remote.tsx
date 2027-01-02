import { createContext, useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { findNodeHandle, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { FocusManager } from '@amazon-devices/react-native-kepler';
import { backTo, Standing } from '../logic/standing.ts';
import { color } from './theme.ts';

type Spot = RefObject<View | null>;
interface PageSpots { stood(spot: Spot): void; there(spot: Spot, first: boolean): () => void }
const ScreenContext = createContext<PageSpots | undefined>(undefined);

/** What the remote stands on, on any page. */
export const standing = new Standing<PageSpots>();

/** Vega needs a moment to lay a screen out before something on it can take the focus. */
const SETTLE_MS = 60;
/** A page looks this often whether something has the focus, and acts when twice in a row nothing had. By then whatever was on its way has landed. */
const LOOK_MS = 250;

const goTo = (spot: View | null | undefined) => {
  const tag = spot && findNodeHandle(spot);
  if (tag) FocusManager.focus(tag);
};

/**
 * One page. A page that another one covers stays as it was, out of reach, and has its focus back when it is shown
 * again: Vega remembers no focus by itself.
 */
export function Screen({ shown, children }: { shown: boolean; children: ReactNode }) {
  const last = useRef<Spot | undefined>(undefined);
  const covered = useRef(false);
  // While a page goes and comes, Vega puts the focus on things nobody chose. Those do not count.
  const settled = useRef(true);
  if (!shown) settled.current = false;
  /** What the page has, the oldest first, and whether the page begins with it. */
  const spots = useRef(new Map<Spot, boolean>());
  const page = useMemo((): PageSpots => ({
    there: (spot, first) => {
      spots.current.set(spot, first);
      return () => void spots.current.delete(spot);
    },
    stood: (spot) => {
      if (settled.current) last.current = spot;
    },
  }), []);
  useEffect(() => {
    if (!shown) {
      covered.current = true;
      standing.leave(page);
      return undefined;
    }
    if (!covered.current) return undefined;
    covered.current = false;
    const timer = setTimeout(() => {
      settled.current = true;
      // What had it can be gone, by what was done on the other page.
      if (last.current) goTo(backTo(last.current, spots.current)?.current);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown, page]);
  // On a slow device the focus can be sent before there is anything to take it, or what had it is made anew. Then the
  // remote would stand on nothing, and no key would ever help.
  useEffect(() => {
    if (!shown) return undefined;
    let lost = 0;
    const timer = setInterval(() => {
      lost = standing.holds(page) ? 0 : lost + 1;
      if (lost > 1) goTo(backTo(last.current, spots.current)?.current);
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [shown, page]);
  return <ScreenContext.Provider value={page}><View style={[StyleSheet.absoluteFill, !shown && styles.away]}>{children}</View></ScreenContext.Provider>;
}

/** How things stand inside is for what is drawn. The rest, such as size and colour, is for what has the focus. */
function split(style: StyleProp<ViewStyle>): [ViewStyle, ViewStyle] {
  const { flexDirection, alignItems, justifyContent, gap, padding, paddingHorizontal, paddingVertical, paddingLeft, paddingRight, ...outside } = StyleSheet.flatten(style) ?? {};
  const inside = { flexDirection, alignItems, justifyContent, gap, padding, paddingHorizontal, paddingVertical, paddingLeft, paddingRight };
  return [outside, Object.fromEntries(Object.entries(inside).filter(([, v]) => v !== undefined))];
}

export interface FocusableProps {
  /** What a screen reader calls it. */
  label: string;
  /** What Select does. Read after the label. */
  hint?: string | undefined;
  /** What stands on the page and cannot have the focus itself, for the one thing that has it first. */
  about?: string | undefined;
  /** One of several, and the one that is in use. */
  chosen?: boolean | undefined;
  onPress?: (() => void) | undefined;
  onFocus?: (() => void) | undefined;
  onBlur?: (() => void) | undefined;
  /** Has the focus when the page opens. */
  first?: boolean | undefined;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  /** Grows a little, as cards do. */
  grows?: boolean;
  /** Not worth coming back to, such as the menu. */
  passing?: boolean;
  /** For taking the focus back. */
  handle?: Ref<{ focus(): void }> | undefined;
  children: ReactNode | ((focused: boolean) => ReactNode);
}
/** Anything the remote can stand on: a ring that is seen from across the room, and Select. */
export function Focusable({ label, hint, about, chosen, onPress, onFocus, onBlur, first = false, radius = 8, style, grows = false, passing = false, handle, children }: FocusableProps) {
  const [on, setOn] = useState(false);
  // Only once: Vega would come back to it each time the page is shown again.
  const [fresh, setFresh] = useState(first);
  const spot = useRef<View>(null);
  const begins = useRef(first);
  const page = useContext(ScreenContext);
  const [outside, inside] = useMemo(() => split(style), [style]);
  const described = useId();
  useEffect(() => (passing ? undefined : page?.there(spot, begins.current)), [page, passing]);
  useEffect(() => () => standing.off(spot), []);
  useImperativeHandle(handle, () => ({ focus: () => goTo(spot.current) }), []);
  return (
    <>
    {about && <Text nativeID={described} style={styles.unseen}>{about}</Text>}
    <Pressable
      ref={spot} role="button" aria-label={label} accessibilityHint={hint} {...(about ? { accessibilityDescribedBy: [described] } : {})} aria-selected={chosen} hasTVPreferredFocus={first && fresh} onPress={onPress}
      onFocus={() => {
        setOn(true);
        setFresh(false);
        standing.on(spot, passing ? undefined : page);
        if (!passing) page?.stood(spot);
        onFocus?.();
      }}
      onBlur={() => {
        setOn(false);
        standing.off(spot);
        onBlur?.();
      }}
      style={[outside, grows && on && styles.grown]}
    >
      {/* Vega reads this out after the label, and everything would be said twice. */}
      <View aria-hidden style={[styles.inside, inside]}>{typeof children === 'function' ? children(on) : children}</View>
      {on && <View pointerEvents="none" style={[styles.ring, { borderRadius: radius + 4 }]} />}
    </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  away: { display: 'none' },
  inside: { flexGrow: 1 },
  unseen: { position: 'absolute', width: 1, height: 1, fontSize: 1, lineHeight: 1, color: 'transparent' },
  grown: { transform: [{ scale: 1.05 }], zIndex: 1 },
  ring: { position: 'absolute', left: -4, right: -4, top: -4, bottom: -4, borderWidth: 2, borderColor: color.primary },
});
