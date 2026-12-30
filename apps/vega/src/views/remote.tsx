import { createContext, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { findNodeHandle, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { FocusManager } from '@amazon-devices/react-native-kepler';
import { color } from './theme.ts';

type Spot = RefObject<View | null>;
const ScreenContext = createContext<{ stood(spot: Spot): void } | undefined>(undefined);

/** Vega needs a moment to lay a screen out before something on it can take the focus. */
const SETTLE_MS = 60;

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
  const page = useMemo(() => ({
    stood: (spot: Spot) => {
      if (settled.current) last.current = spot;
    },
  }), []);
  useEffect(() => {
    if (!shown) {
      covered.current = true;
      return undefined;
    }
    if (!covered.current) return undefined;
    covered.current = false;
    const timer = setTimeout(() => {
      settled.current = true;
      goTo(last.current?.current);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return <ScreenContext.Provider value={page}><View style={[StyleSheet.absoluteFill, !shown && styles.away]}>{children}</View></ScreenContext.Provider>;
}

export interface FocusableProps {
  label: string;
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
export function Focusable({ label, onPress, onFocus, onBlur, first = false, radius = 8, style, grows = false, passing = false, handle, children }: FocusableProps) {
  const [on, setOn] = useState(false);
  // Only once: Vega would come back to it each time the page is shown again.
  const [fresh, setFresh] = useState(first);
  const spot = useRef<View>(null);
  const page = useContext(ScreenContext);
  useImperativeHandle(handle, () => ({ focus: () => goTo(spot.current) }), []);
  return (
    <Pressable
      ref={spot} accessibilityRole="button" accessibilityLabel={label} hasTVPreferredFocus={first && fresh} onPress={onPress}
      onFocus={() => {
        setOn(true);
        setFresh(false);
        if (!passing) page?.stood(spot);
        onFocus?.();
      }}
      onBlur={() => {
        setOn(false);
        onBlur?.();
      }}
      style={[style, grows && on && styles.grown]}
    >
      {typeof children === 'function' ? children(on) : children}
      {on && <View pointerEvents="none" style={[styles.ring, { borderRadius: radius + 4 }]} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  away: { display: 'none' },
  grown: { transform: [{ scale: 1.05 }], zIndex: 1 },
  ring: { position: 'absolute', left: -4, right: -4, top: -4, bottom: -4, borderWidth: 2, borderColor: color.primary },
});
