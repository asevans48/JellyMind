import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { Icon, type IconName } from './icons.tsx';
import { Focusable } from './remote.tsx';
import { color, safe, type } from './theme.ts';

export type Place = 'home' | 'account';
const PLACES: { icon: IconName; label: string; to?: Place }[] = [
  { icon: 'home', label: 'Home', to: 'home' },
  // Not to be reached yet, but where they will be.
  { icon: 'search', label: 'Search' }, { icon: 'channels', label: 'Channels' }, { icon: 'heart', label: 'My list' },
  { icon: 'user', label: 'Account', to: 'account' },
];

/** On the left edge of every page. It opens over the page while it has the focus, so nothing moves. */
export function Menu({ at, go }: { at: Place; go(place: Place): void }) {
  const [focused, setFocused] = useState<string>();
  const open = focused !== undefined;
  return (
    <TVFocusGuideView autoFocus trapFocusUp trapFocusDown trapFocusLeft style={[styles.menu, open && styles.open]}>
      <Text style={[type.title, styles.brand]}>{open ? 'JellyMind' : ''}</Text>
      {PLACES.map(({ icon, label, to }) => (to ? (
        <Focusable
          key={label} passing label={label} onPress={() => go(to)} style={[styles.place, open && styles.wide]}
          onFocus={() => setFocused(label)} onBlur={() => setFocused((f) => (f === label ? undefined : f))}
        >
          <Icon name={icon} size={20} color={to === at ? color.primary : color.text} />
          {open && <Text style={[type.title, to === at && styles.here]}>{label}</Text>}
        </Focusable>
      ) : (
        <View key={label} style={[styles.place, styles.later, open && styles.wide]}>
          <Icon name={icon} size={20} color={color.soft} />
          {open && <Text style={[type.title, { color: color.soft }]}>{label}</Text>}
          {open && <Text style={[type.small, styles.soon]}>Later</Text>}
        </View>
      )))}
    </TVFocusGuideView>
  );
}

const styles = StyleSheet.create({
  menu: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 88, paddingLeft: safe.x - 6, paddingVertical: safe.y, justifyContent: 'center', gap: 10, zIndex: 5 },
  open: { width: 256, backgroundColor: color.background, borderRightWidth: 1, borderColor: color.outline },
  brand: { position: 'absolute', left: safe.x, top: safe.y + 8, color: color.primary },
  place: { width: 36, height: 36, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 8 },
  wide: { width: 190 },
  here: { color: color.primary },
  later: { opacity: 0.55 },
  soon: { marginLeft: 'auto', marginRight: 10 },
});
