import { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Session, State } from '../logic/session.ts';
import { Button } from './parts.tsx';
import { Focusable } from './remote.tsx';
import { color, safe, type } from './theme.ts';

/**
 * Text that Select opens the television's keyboard for. The keyboard covers most of the screen and opens as soon as a
 * text field has the focus, so there is one only while someone types: the screen can be read first, and passed over.
 */
function Field({ label, value, secret = false, first = false, example, change, done }: { label: string; value: string; secret?: boolean; first?: boolean; example?: string; change(text: string): void; done?(): void }) {
  const [typing, setTyping] = useState(false);
  const box = useRef<{ focus(): void }>(null);
  const close = () => {
    setTyping(false);
    box.current?.focus();
  };
  useEffect(() => {
    if (!typing) return undefined;
    // Back closes the keyboard and leaves the focus in the text field, which nobody can see.
    const hidden = Keyboard.addListener('keyboardDidHide', close);
    return () => hidden.remove();
  }, [typing]);
  return (
    <View style={styles.field}>
      <Text style={type.small}>{label}</Text>
      <Focusable first={first} label={`${label}, ${value && !secret ? value : value ? 'filled in' : 'empty'}`} handle={box} onPress={() => setTyping(true)} style={styles.input}>
        <Text style={[styles.typed, !value && { color: color.muted }]} numberOfLines={1}>{(secret ? '•'.repeat(value.length) : value) || example || ''}</Text>
      </Focusable>
      {typing && (
        <TextInput
          autoFocus defaultValue={value} onChangeText={change} secureTextEntry={secret} accessibilityLabel={label} placeholder={example} autoCapitalize="none" autoCorrect={false}
          returnKeyType={done ? 'go' : 'done'} onBlur={() => setTyping(false)} style={styles.hidden}
          onSubmitEditing={() => {
            close();
            done?.();
          }}
        />
      )}
    </View>
  );
}
const Problem = ({ children }: { children: string | undefined }) => (children ? <Text accessibilityRole="alert" style={[type.body, { color: color.warning }]}>{children}</Text> : null);
const Brand = () => <Text style={[type.medium, { color: color.primary }]}>JellyMind</Text>;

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
        <Text style={type.body}>Type the address of the computer it runs on. It says which Jellyfin server to sign in to.</Text>
        <Field first label="Address" value={address} change={change} done={go} example="media-box:8765" />
        <Problem>{state.problem}</Problem>
        <View style={styles.row}><Button primary label={state.busy ? 'Asking it…' : 'Continue'} onPress={go} /></View>
        <Text style={[type.small, { color: color.muted }]}>Your sign-in is sent to that server with each question, and it keeps your ratings, lists and queue for all your devices. Use only a server you trust.</Text>
      </View>
    </View>
  );
}

export function SignIn({ session, state }: { session: Session; state: Extract<State, { phase: 'sign-in' }> }) {
  const { server, quick, readOnly, busy, problem } = state;
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const typed = useRef('');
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
          {quick.state !== 'failed' && <Text style={type.body}>On your phone or computer, open Jellyfin where you are signed in. Choose Quick Connect in the menu of your account, and enter this code.</Text>}
          {quick.state === 'code' ? <Text accessibilityLabel={`Code ${quick.code}`} style={styles.code}>{`${quick.code.slice(0, 3)} ${quick.code.slice(3)}`}</Text>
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
        <Focusable first label={`Read-only, ${readOnly ? 'on' : 'off'}`} onPress={() => session.setReadOnly(!readOnly)} style={styles.switch}>
          <View style={[styles.track, readOnly && styles.trackOn]}><View style={[styles.knob, readOnly && styles.knobOn]} /></View>
          <View style={styles.choice}>
            <Text style={type.title}>{`Read-only is ${readOnly ? 'on' : 'off'}`}</Text>
            <Text style={type.small}>{readOnly ? 'Your library is never changed. Your progress and lists are kept on your JellyMind server.' : 'Your progress and lists are saved to your Jellyfin account.'}</Text>
          </View>
        </Focusable>
        <Button label="Use another server" onPress={() => session.otherServer()} />
      </View>
    </View>
  );
}

/** Signed in, but the library cannot be read. */
export function Away({ session, state }: { session: Session; state: Extract<State, { phase: 'away' }> }) {
  return (
    <View style={styles.page}>
      <Brand />
      <View style={styles.narrow}>
        <Text style={type.large}>{`${state.server.jellyfin.name} is not answering`}</Text>
        <Text style={type.body}>{`${state.problem}. You are still signed in, and JellyMind keeps trying.`}</Text>
        <View style={styles.row}>
          <Button first primary label={state.busy ? 'Trying…' : 'Try again'} onPress={() => void session.retry()} />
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
  field: { gap: 6 },
  input: { height: 38, borderRadius: 8, borderWidth: 1, borderColor: color.outline, backgroundColor: color.raised, paddingHorizontal: 12, justifyContent: 'center' },
  typed: { fontSize: 15, lineHeight: 20, color: color.text },
  hidden: { position: 'absolute', left: 12, bottom: 0, width: 200, height: 38, opacity: 0 },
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
