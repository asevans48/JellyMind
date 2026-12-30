import { useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { explain } from '../logic/problems.ts';
import { sentences } from '../logic/spoken.ts';
import { HIDDEN } from '../logic/viewer.ts';
import { Button, titlesOf, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

/** Who is signed in, to what, what shapes their suggestions, and the way out. */
export function Account({ signOut }: { signOut(): void }) {
  const { viewer, go, say } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const [asked, setAsked] = useState<'out' | 'clear'>();
  const [clearing, setClearing] = useState(false);
  const watched = useMemo(() => viewer.history().length, [viewer, home]);
  const hidden = useMemo(() => viewer.row(HIDDEN)?.cards.length ?? 0, [viewer, home]);
  const { jellyfin, url } = viewer.server;
  const facts: [string, string][] = [
    ['Signed in as', viewer.name], ['Jellyfin', `${jellyfin.name}, at ${jellyfin.address}`], ['JellyMind server', url],
    ['Read-only', viewer.readOnly ? 'On. Your library is never changed. Your progress and lists are kept on your JellyMind server.' : 'Off. Your progress and lists are saved to your Jellyfin account.'],
  ];
  const all = facts.map(([k, v]) => `${k}: ${v}`);
  const clear = () => {
    if (clearing) return;
    setClearing(true);
    viewer.clearHistory().then(({ cleared, of }) => say(cleared < of ? `Cleared ${cleared} of ${titlesOf(of)}. Jellyfin refused the rest` : `${titlesOf(cleared)} cleared from your history`), (e: unknown) => say(explain(e))).finally(() => {
      setClearing(false);
      setAsked(undefined);
    });
  };
  const question = asked === 'out' ? 'Sign out on this television? Your lists and progress stay where they are kept.'
    : `Clear ${titlesOf(watched)} from your history? ${viewer.readOnly ? 'Watched marks and places to resume are cleared on your JellyMind server only. Jellyfin keeps its own.'
      : 'Watched marks and places to resume are removed from your Jellyfin account, for all your devices. They cannot be brought back.'}`;
  return (
    <View style={styles.page}>
      <Text style={type.large}>Account</Text>
      <View style={styles.facts}>
        {facts.map(([k, v]) => <View key={k} style={styles.fact}><Text style={[type.body, styles.name]}>{k}</Text><Text style={[type.body, styles.value]}>{v}</Text></View>)}
      </View>
      {viewer.problem && <Text style={[type.body, { color: color.warning }]}>{viewer.problem}</Text>}
      {asked ? (
        <>
          <Text style={[type.body, styles.question]}>{question}</Text>
          <View style={styles.actions}>
            <Button key={`no ${asked}`} first label={asked === 'out' ? 'Stay signed in' : 'Keep them'} about={question} onPress={() => !clearing && setAsked(undefined)} />
            <Button key={`yes ${asked}`} label={asked === 'out' ? 'Sign out' : clearing ? 'Clearing…' : 'Clear them'} onPress={asked === 'out' ? signOut : clear} />
          </View>
        </>
      ) : (
        <>
          <View style={styles.part}>
            <Text style={type.medium}>Suggestions</Text>
            <Text style={type.body}>{`${watched ? `You have watched or started ${titlesOf(watched)}, which ${watched === 1 ? 'shapes' : 'shape'} what is suggested.` : 'You have not watched anything yet.'}${hidden ? ` ${titlesOf(hidden)} you are not interested in ${hidden === 1 ? 'is' : 'are'} left out.` : ''}`}</Text>
            <View style={styles.actions}>
              {hidden > 0 && <Button first label="See what is left out" hint="From there it can be suggested again" onPress={() => go({ name: 'row', id: HIDDEN })} />}
              {watched > 0 && <Button first={!hidden} label="Clear watch history" onPress={() => setAsked('clear')} />}
            </View>
          </View>
          <View style={styles.actions}><Button key="ask" first={!hidden && !watched} label="Sign out" about={sentences(...all)} onPress={() => setAsked('out')} /></View>
        </>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  page: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 20 },
  facts: { gap: 12 },
  fact: { flexDirection: 'row' },
  name: { width: 150, color: color.muted },
  value: { width: 640, color: color.text },
  part: { gap: 10 },
  question: { width: 700, color: color.text },
  actions: { flexDirection: 'row', gap: 14 },
});
