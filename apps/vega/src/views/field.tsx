import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { Focusable, standing } from './remote.tsx';
import { color, type } from './theme.ts';

/**
 * Text that Select opens the television's keyboard for. The keyboard covers most of the screen and opens as soon as a
 * text field has the focus, so there is one only while someone types: the screen can be read first, and passed over.
 */
export interface FieldProps {
  label: string;
  value: string;
  secret?: boolean;
  first?: boolean;
  /** What the page says besides. */
  about?: string | undefined;
  /** Shown while it is empty. */
  example?: string;
  /** The page says already what it is for. */
  bare?: boolean;
  onFocus?(): void;
  /** For giving it the focus. */
  handle?: Ref<{ focus(): void }>;
  change(text: string): void;
  done?(): void;
}
export function Field({ label, value, about, secret = false, first = false, bare = false, example, onFocus, handle, change, done }: FieldProps) {
  const [typing, setTyping] = useState(false);
  const box = useRef<{ focus(): void }>(null);
  useImperativeHandle(handle, () => ({ focus: () => box.current?.focus() }), []);
  const close = () => {
    setTyping(false);
    box.current?.focus();
  };
  useEffect(() => {
    if (!typing) return undefined;
    standing.typing = true;
    // Back closes the keyboard and leaves the focus in the text field, which nobody can see.
    const hidden = Keyboard.addListener('keyboardDidHide', close);
    return () => {
      standing.typing = false;
      hidden.remove();
    };
  }, [typing]);
  return (
    <View style={styles.field}>
      {!bare && <Text style={type.small}>{label}</Text>}
      <Focusable first={first} label={`${label}, text field, ${value && !secret ? value : value ? 'filled in' : 'empty'}`} hint="Opens the keyboard" about={about} handle={box} onFocus={onFocus} onPress={() => setTyping(true)} style={styles.input}>
        <Text style={[styles.typed, !value && { color: color.muted }]} numberOfLines={1}>{(secret ? '•'.repeat(value.length) : value) || example || ''}</Text>
      </Focusable>
      {typing && (
        <TextInput
          autoFocus defaultValue={value} onChangeText={change} secureTextEntry={secret} aria-label={label} placeholder={example} autoCapitalize="none" autoCorrect={false}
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

const styles = StyleSheet.create({
  field: { gap: 6 },
  input: { height: 38, borderRadius: 8, borderWidth: 1, borderColor: color.outline, backgroundColor: color.raised, paddingHorizontal: 12, justifyContent: 'center' },
  typed: { fontSize: 15, lineHeight: 20, color: color.text },
  hidden: { position: 'absolute', left: 12, bottom: 0, width: 200, height: 38, opacity: 0 },
});
