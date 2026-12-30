import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { sentences } from '../logic/spoken.ts';
import type { Session, State } from '../logic/session.ts';
import { Field } from './field.tsx';
import { Button } from './parts.tsx';
import { Focusable } from './remote.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, safe, type } from './theme.ts';

function Problem({ children }: { children: string | undefined }) {
  useAnnounced(children, true);
  return children ? <Text style={[type.body, { color: color.warning }]}>{children}</Text> : null;
}
const Brand = () => <Text style={[type.medium, { color: color.primary }]}>JellyMind</Text>;

const WHERE = 'Type the address of the computer it runs on. It says which Jellyfin server to sign in to.';
const BY_CODE = 'On your phone or computer, open Jellyfin where you are signed in. Choose Quick Connect in the menu of your account, and enter this code.';
export function Connect({ session, state }: { session: Session; state: Extract<State, { phase: 'connect' }> }) {
  const [address, setAddress] = useState(state.address);
  // The keyboard's own button can come before the last letter was drawn.
  const typed = useRef(state.address);
  const go = () => void session.connect(typed.current);
  const change = (text: string) => {
    typed.current = text;
    setAddress(text);
  };
  return (
    <View style={styles.page}>
      <Brand />
      <View style={styles.narrow}>
        <Text style={type.large}>Where is your JellyMind server?</Text>
        <Text style={type.body}>{WHERE}</Text>
        <Field first label="Address of your JellyMind server" about={WHERE} value={address} change={change} done={go} example="media-box:8765" />
        <Problem>{state.problem}</Problem>
        <View style={styles.row}><Button primary label={state.busy ? 'Asking it…' : 'Continue'} onPress={go} /></View>
        <Text style={[type.small, { color: color.muted }]}>Your sign-in is sent to that server with each question, and it keeps your ratings, lists and queue for all your devices. Use only a server you trust.</Text>
      </View>
    </View>
  );
}

const ON = 'Your library is never changed. Your progress and lists are kept on your JellyMind server.';
const OFF = 'Your progress and lists are saved to your Jellyfin account.';
export function SignIn({ session, state }: { session: Session; state: Extract<State, { phase: 'sign-in' }> }) {
  const { server, quick, readOnly, busy, problem } = state;
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const typed = useRef('');
  // Digit by digit, or it would be read as one large number.
  const code = quick.state === 'code' ? `The code is ${[...quick.code].join(' ')}. ${BY_CODE}` : undefined;
  useAnnounced(code);
  const go = () => void session.signIn(name, typed.current);
  const change = (text: string) => {
    typed.current = text;
    setPassword(text);
  };
  return (
    <View style={styles.page}>
      <Brand />
      <View style={styles.title}>
        <Text style={type.large}>Sign in to Jellyfin</Text>
        <Text style={type.small} numberOfLines={1}>{`${server.jellyfin.name}, at ${server.jellyfin.address}`}</Text>
      </View>
      <View style={styles.columns}>
        <View style={styles.column}>
          <Text style={type.medium}>With a code</Text>
          {quick.state !== 'failed' && <Text style={type.body}>{BY_CODE}</Text>}
          {quick.state === 'code' ? <Text style={styles.code}>{`${quick.code.slice(0, 3)} ${quick.code.slice(3)}`}</Text>
            : quick.state === 'asking' ? <Text style={[type.body, styles.waiting]}>Asking for a code…</Text>
            : <><Problem>{quick.problem}</Problem><View style={styles.row}><Button label="Ask for a code again" onPress={() => void session.askForCode()} /></View></>}
          {quick.state === 'code' && <Text style={type.small}>This screen goes on by itself once the code is entered.</Text>}
        </View>
        <View style={styles.line} />
        <View style={styles.column}>
          <Text style={type.medium}>With your name and password</Text>
          <Field label="Name" value={name} change={setName} />
          <Field secret label="Password" value={password} change={change} done={go} />
          <Problem>{problem}</Problem>
          <View style={styles.row}><Button primary label={busy ? 'Signing in…' : 'Sign in'} onPress={go} /></View>
        </View>
      </View>
      <View style={styles.foot}>
        <Focusable first label={`Read-only, switch, ${readOnly ? 'on' : 'off'}`} about={sentences(readOnly ? ON : OFF, code)} onPress={() => session.setReadOnly(!readOnly)} style={styles.switch}>
          <View style={[styles.track, readOnly && styles.trackOn]}><View style={[styles.knob, readOnly && styles.knobOn]} /></View>
          <View style={styles.choice}>
            <Text style={type.title}>{`Read-only is ${readOnly ? 'on' : 'off'}`}</Text>
            <Text style={type.small}>{readOnly ? ON : OFF}</Text>
          </View>
        </Focusable>
        <Button label="Use another server" onPress={() => session.otherServer()} />
      </View>
    </View>
  );
}

/** Signed in, but the library cannot be read. */
export function Away({ session, state }: { session: Session; state: Extract<State, { phase: 'away' }> }) {
  const what = `${state.problem}. You are still signed in, and JellyMind keeps trying.`;
  return (
    <View style={styles.page}>
      <Brand />
      <View style={styles.narrow}>
        <Text style={type.large}>{`${state.server.jellyfin.name} is not answering`}</Text>
        <Text style={type.body}>{what}</Text>
        <View style={styles.row}>
          <Button first primary label={state.busy ? 'Trying…' : 'Try again'} about={`${state.server.jellyfin.name} is not answering. ${what}`} onPress={() => void session.retry()} />
          <Button label="Use another server" onPress={() => session.otherServer()} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: safe.x + 16, paddingVertical: safe.y + 6, backgroundColor: color.background },
  narrow: { flex: 1, width: 560, justifyContent: 'center', alignSelf: 'center', gap: 14 },
  title: { marginTop: 14, gap: 4 },
  row: { flexDirection: 'row', gap: 14, marginTop: 2 },
  columns: { flex: 1, flexDirection: 'row', gap: 32, marginTop: 18, marginBottom: 20 },
  column: { flex: 1, gap: 10 },
  line: { width: 1, backgroundColor: color.outline },
  code: { fontSize: 52, lineHeight: 62, fontWeight: '800', letterSpacing: 6, color: color.text, marginTop: 6 },
  waiting: { height: 62, marginTop: 6 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switch: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: color.surface, borderRadius: 8 },
  choice: { gap: 2 },
  track: { width: 38, height: 22, borderRadius: 11, backgroundColor: color.outline, padding: 3 },
  trackOn: { backgroundColor: color.primary },
  knob: { width: 16, height: 16, borderRadius: 8, backgroundColor: color.text },
  knobOn: { marginLeft: 16, backgroundColor: color.onPrimary },
});
