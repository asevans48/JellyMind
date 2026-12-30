import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

/** Who is signed in, to what, and the way out. */
export function Account({ signOut }: { signOut(): void }) {
  const { viewer } = useDesk();
  const [asked, setAsked] = useState(false);
  const { jellyfin, url } = viewer.server;
  const facts: [string, string][] = [
    ['Signed in as', viewer.name], ['Jellyfin', `${jellyfin.name}, at ${jellyfin.address}`], ['JellyMind server', url],
    ['Read-only', viewer.readOnly ? 'On. Your library is never changed. Your progress and lists are kept on your JellyMind server.' : 'Off. Your progress and lists are saved to your Jellyfin account.'],
  ];
  return (
    <View style={styles.page}>
      <Text style={type.large}>Account</Text>
      <View style={styles.facts}>
        {facts.map(([k, v]) => <View key={k} style={styles.fact}><Text style={[type.body, styles.name]}>{k}</Text><Text style={[type.body, styles.value]}>{v}</Text></View>)}
      </View>
      {viewer.problem && <Text style={[type.body, { color: color.warning }]}>{viewer.problem}</Text>}
      {asked ? (
        <>
          <Text style={type.body}>Sign out on this television? Your lists and progress stay where they are kept.</Text>
          <View style={styles.actions}>
            <Button first label="Stay signed in" onPress={() => setAsked(false)} />
            <Button label="Sign out" onPress={signOut} />
          </View>
        </>
      ) : <View style={styles.actions}><Button key="ask" first label="Sign out" onPress={() => setAsked(true)} /></View>}
    </View>
  );
}
const styles = StyleSheet.create({
  page: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 20 },
  facts: { gap: 12 },
  fact: { flexDirection: 'row' },
  name: { width: 150, color: color.muted },
  value: { width: 560, color: color.text },
  actions: { flexDirection: 'row', gap: 14 },
});
