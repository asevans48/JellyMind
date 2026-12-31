import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { explain } from '../logic/problems.ts';
import { askDelete } from '../logic/questions.ts';
import { Field } from './field.tsx';
import { Button, Message, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

/** As long as a name may be. */
const LONGEST = 100;

/** Another name for one of the viewer's channels, or its end. */
export function Channel({ id }: { id: string }) {
  const { viewer, leave, say } = useDesk();
  const [kept, setKept] = useState(() => viewer.own(id));
  const [name, setName] = useState(kept?.title ?? '');
  const [asked, setAsked] = useState<'no' | 'yes' | 'kept'>('no');
  const [busy, setBusy] = useState(false);
  const field = useRef<{ focus(): void }>(null);
  if (!kept) return <Message>That channel is not there any more.</Message>;
  const title = name.trim();
  const work = (what: () => Promise<void>, done: () => void) => {
    if (busy) return;
    setBusy(true);
    what().then(done, (e: unknown) => say(explain(e))).finally(() => setBusy(false));
  };
  const rename = () => {
    if (!title) return say('A channel needs a name');
    if (title === kept.title) return undefined;
    // The button that was pressed goes away once the name is saved.
    field.current?.focus();
    return work(() => viewer.renameChannel(id, title), () => {
      setKept({ ...kept, title });
      setName(title);
      say(`Now called ${title}`);
    });
  };
  const remove = () => work(() => viewer.removeChannel(id), () => {
    say(`${kept.title} deleted`);
    leave();
  });
  const question = askDelete(kept);
  return (
    <View style={styles.page}>
      <View style={styles.head}>
        <Text style={type.large} numberOfLines={2}>{kept.title}</Text>
        <Text style={type.body}>{kept.shared ? 'A channel of yours, for everyone on your JellyMind server.' : 'A channel of yours. Only you see it.'}</Text>
      </View>
      {asked === 'yes' ? (
        <>
          <Text style={[type.body, styles.question]}>{question}</Text>
          <View style={styles.actions}>
            <Button key="keep" first label="Keep it" about={question} onPress={() => !busy && setAsked('kept')} />
            <Button key="delete" label={busy ? 'Deleting…' : 'Delete it'} onPress={remove} />
          </View>
        </>
      ) : (
        <>
          <View style={styles.name}><Field first={asked === 'no'} handle={field} label="Name" value={name} change={(text) => setName(text.slice(0, LONGEST))} done={rename} /></View>
          <View style={styles.actions}>
            {title !== '' && title !== kept.title && <Button key="save" primary label="Save name" onPress={rename} />}
            <Button key="ask" first={asked === 'kept'} label="Delete channel" hint="Asks first" onPress={() => setAsked('yes')} />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 24 },
  head: { gap: 6, width: 700 },
  name: { width: 420 },
  question: { width: 600, color: color.text },
  actions: { flexDirection: 'row', gap: 14 },
});
