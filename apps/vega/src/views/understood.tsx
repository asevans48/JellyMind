import type { Chip } from '@jellymind/app-logic';
import { StyleSheet } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { Button } from './parts.tsx';
import { PAGE, safe, screen } from './theme.ts';

/** One line of them, with the room below it. */
const LINE = 46;
/** What the words were understood as needs this much room. How wide a button is, only its letters say. */
export function heightOf(chips: readonly Chip[], more: readonly string[] = []): number {
  let [lines, used] = [0, screen.width];
  for (const l of [...chips.map((c) => c.label), ...more]) {
    const width = 70 + l.length * 7.5;
    if (used + width > screen.width - PAGE - safe.x) [lines, used] = [lines + 1, 0];
    used += width;
  }
  return LINE * lines;
}

/**
 * What words were understood as, each to be taken away by itself. With `all`, a way back to everything. As wide as the
 * page for the remote: Down from a field on the right would pass these on the left by and land on a poster.
 */
export const Understood = ({ chips, top, take, all, onFocus }: { chips: readonly Chip[]; top: number; take(without: Chip['without']): void; all?: (() => void) | undefined; onFocus?(): void }) => (
  <TVFocusGuideView autoFocus trapFocusRight style={[styles.chips, { top }]}>
    {chips.map((c) => <Button key={c.id} icon="close" label={c.label} spoken={`Understood as: ${c.label}`} hint="Takes it away, to find more" onFocus={onFocus} onPress={() => take(c.without)} />)}
    {all && <Button label="Show all" onFocus={onFocus} onPress={all} />}
  </TVFocusGuideView>
);

const styles = StyleSheet.create({ chips: { position: 'absolute', left: PAGE, right: safe.x, flexDirection: 'row', flexWrap: 'wrap', gap: 10 } });
