import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTVEventHandler } from '@amazon-devices/react-native-kepler';
import type { Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { askForget } from '../logic/questions.ts';
import { about } from '../logic/title.ts';
import { Grid } from './grid.tsx';
import { Backdrop, Button, Message, Nothing, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

const TOP = 132;
/** How often, and how many times, the focus is sent to a title that Vega has yet to draw. */
const [AGAIN_MS, TIMES] = [80, 15];

/** What was watched or started, the latest first. Select takes a title out of it. */
export function History({ shown }: { shown: boolean }) {
  const { viewer, go, open } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const cards = useMemo(() => viewer.history(), [viewer, home]);
  const sections = useMemo(() => [{ named: true, items: cards.map((card) => ({ card })) }], [cards]);
  const [focused, setFocused] = useState<Card>();
  /** Where the title stood that was asked about. The one that has its place by now gets the focus, or else the last. */
  const wanted = useRef<number>(undefined);
  const handles = useMemo(() => new Map<number, { focus(): void }>(), []);
  useEffect(() => {
    if (!shown || wanted.current === undefined || !cards.length) return undefined;
    const place = Math.min(wanted.current, cards.length - 1);
    let times = 0;
    const timer = setInterval(() => {
      if (wanted.current === undefined || ++times > TIMES) return clearInterval(timer);
      return handles.get(place)?.focus();
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [shown, cards, handles]);
  // Read again after a change, and it may be gone.
  const at = focused && cards.find((c) => c.id === focused.id);
  useTVEventHandler(({ eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number }) => {
    if (!shown || eventKeyAction === 1) return;
    wanted.current = undefined;
    if (eventType === 'menu' && at) open(at);
  });
  if (!cards.length) return <Nothing text="Nothing is in your watch history any more." />;
  const { title, line } = at ? about(at) : { title: '', line: '' };
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <Text style={type.large}>Watch history</Text>
        <Text style={type.body} numberOfLines={1}><Text style={{ color: color.text }}>{title || ' '}</Text>{line && `   ${line}`}</Text>
        <Text style={type.small}>Select takes a title out. The menu button opens its page.</Text>
      </View>
      <Grid
        first sections={sections} top={TOP} hint="Takes it out of your history, after a question. The menu button opens its page" onFocus={setFocused}
        select={(card, place) => {
          wanted.current = place;
          go({ name: 'forget', id: card.id });
        }}
        hold={(place, h) => void (h ? handles.set(place, h) : handles.delete(place))}
      />
    </View>
  );
}

/** The question before one title is taken out. */
export function Forget({ id }: { id: string }) {
  const { viewer, leave, say } = useDesk();
  // As it was when it was asked about.
  const [card] = useState(() => viewer.card(id));
  const [busy, setBusy] = useState(false);
  if (!card) return <Message>This title is not in your library any more.</Message>;
  const question = askForget(card, viewer.readOnly);
  const forget = () => {
    if (busy) return;
    setBusy(true);
    viewer.forget(id).then(() => {
      say(`${card.title} is out of your history`);
      leave();
    }, (e: unknown) => {
      say(explain(e));
      setBusy(false);
    });
  };
  return (
    <View style={StyleSheet.absoluteFill}>
      <Backdrop art={card.wide} />
      <View style={styles.page}>
        <Text style={type.large} numberOfLines={2}>{card.title}</Text>
        <Text style={[type.body, styles.question]}>{question}</Text>
        <View style={styles.actions}>
          <Button first label="Keep it" about={question} onPress={() => !busy && leave()} />
          <Button label={busy ? 'Taking it out…' : 'Take it out'} onPress={forget} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 7 },
  page: { position: 'absolute', left: PAGE, right: safe.x, top: 0, bottom: 0, justifyContent: 'center', gap: 20 },
  question: { width: 560, color: color.text },
  actions: { flexDirection: 'row', gap: 14 },
});
