import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

/** Long enough to be read out. Then it goes, so that nobody who looks through the page word by word comes upon it. */
const STAYS_MS = 10_000;
let hear: (text: string, urgent: boolean) => void = () => {};
/** Has a screen reader say what appeared by itself. `urgent` breaks off what it is saying. Without one, nothing happens. */
export const announce = (text: string, urgent = false): void => hear(text, urgent);

/**
 * What a screen reader is to say, where nobody sees it. A live region has to be there before its text changes, so this
 * is on the screen for as long as the app is.
 */
export function Speaker() {
  const [said, setSaid] = useState({ text: '', urgent: false, times: 0 });
  useEffect(() => {
    hear = (text, urgent) => setSaid((s) => ({ text, urgent, times: s.times + 1 }));
    return () => {
      hear = () => {};
    };
  }, []);
  useEffect(() => {
    if (!said.text) return undefined;
    const timer = setTimeout(() => setSaid((s) => ({ ...s, text: '' })), STAYS_MS);
    return () => clearTimeout(timer);
  }, [said]);
  // The same words once more are no change, and would not be heard. A space nobody hears makes them one.
  const text = said.text && said.text + (said.times % 2 ? '\u00A0' : '');
  return (
    <View pointerEvents="none" style={styles.away}>
      <Text aria-live="polite" style={styles.text}>{said.urgent ? '' : text}</Text>
      <Text aria-live="assertive" style={styles.text}>{said.urgent ? text : ''}</Text>
    </View>
  );
}
/** Says it when it appears, and again when it is another. */
export function useAnnounced(text: string | undefined, urgent = false): void {
  useEffect(() => {
    if (text) announce(text, urgent);
  }, [text, urgent]);
}

const styles = StyleSheet.create({
  away: { position: 'absolute', left: 0, bottom: 0, width: 1, height: 1, overflow: 'hidden' },
  text: { fontSize: 1, lineHeight: 1, color: 'transparent' },
});
