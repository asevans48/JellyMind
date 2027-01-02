import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { facts, leavesOut, LONGEST_NAME, newSeed, wordsFor, type Card, type ChannelDraft } from '@jellymind/app-logic';
import { linesOf, mayBeSaved, nameOf, type Choice, type Line, type LineId } from '../logic/editor.ts';
import { explain } from '../logic/problems.ts';
import { aloud, sentences } from '../logic/spoken.ts';
import { Field } from './field.tsx';
import { Icon } from './icons.tsx';
import { Art, Button, Message, POSTER, titlesOf, useDesk } from './parts.tsx';
import { Focusable } from './remote.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

const TOP = 112;
const LINES = 292;
const LINE = 34;
const BESIDE = PAGE + LINES + 26;
const WIDTH = screen.width - BESIDE - safe.x;
const GAP = 8;
const OPTION = { width: (WIDTH - GAP) / 2, height: 34 };
const STEP = OPTION.height + GAP;
/** How many lines of choices stand above the one with the focus, once they move. */
const ABOVE = 3;
/** Under what the line means. */
const CHOICES = TOP + 44;
const SHOWN = 8;

type At = LineId | 'shared' | 'save';

/** Makes a channel from rules, or changes what is on one. On the left what there is to say, and on the right the choices for it. */
export function EditChannel({ id }: { id?: string | undefined }) {
  const { viewer } = useDesk();
  const [start] = useState(() => (id === undefined ? { draft: { title: '', seed: newSeed(), rules: { anyGenre: true } } satisfies ChannelDraft, shared: false } : { draft: viewer.draft(id), shared: viewer.own(id)?.shared ?? false }));
  if (!start.draft) return <Message>That channel is not there any more.</Message>;
  return <Editor from={start.draft} wasShared={start.shared} />;
}

function Editor({ from, wasShared }: { from: ChannelDraft; wasShared: boolean }) {
  const { viewer, leave, turnTo, say } = useDesk();
  const [c, setC] = useState(from);
  const [shared, setShared] = useState(wasShared);
  const [at, setAt] = useState<At>('name');
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState<Card[]>();
  // Hidden titles are on no channel, and are not counted either.
  const titles = useMemo(() => viewer.titles(), [viewer]);
  const lines = useMemo(() => linesOf(c, titles, from.without), [c, titles, from]);
  useEffect(() => {
    let current = true;
    viewer.preview(c).then((cards) => current && setOn(cards), () => {});
    return () => {
      current = false;
    };
  }, [viewer, c]);
  // Back leaves without a question. Then it should be known that this was no way to save it.
  const open = useRef(false);
  open.current = c !== from || shared !== wasShared;
  const saved = useRef(false);
  useEffect(() => () => {
    if (open.current && !saved.current) say(from.id ? `${from.title} stays as it was` : 'No channel was made');
  }, [say, from]);
  const save = () => {
    if (busy) return undefined;
    if (!nameOf(c)) return say('A channel needs a name');
    if (!mayBeSaved(c, titles)) return say('Nothing that this channel starts from is in your library any more');
    setBusy(true);
    return viewer.saveChannel(c, shared).then((kept) => {
      saved.current = true;
      say(`${nameOf(c)} is saved`);
      if (from.id) leave();
      else turnTo({ name: 'channels', id: kept });
    }, (e: unknown) => {
      say(explain(e));
      setBusy(false);
    });
  };
  const line = lines.find((l) => l.id === at);
  const choices = useRef<{ focus(): void }>(null);
  const words = facts(c.rules && wordsFor(c.rules), leavesOut(c));
  const count = !on ? '' : on.length ? `${titlesOf(on.length)} on this channel now` : c.rules ? 'No titles match these rules. Take one away' : 'Nothing is on this channel now';
  // Not when the page opens, where the first line is read out.
  useAnnounced(c === from ? undefined : count);
  const heading = from.id ? `Change ${from.title}` : 'New channel';
  const means = at === 'shared' ? (shared ? 'Everyone on your JellyMind server sees this channel. Only you can change it.' : 'Only you see this channel.') : at === 'save' ? words : line?.means;
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <Text style={type.large} numberOfLines={1}>{heading}</Text>
        <Text style={type.body} numberOfLines={1}><Text style={{ color: on?.length === 0 ? color.warning : color.primary }}>{count || ' '}</Text>{words && `   ${words}`}</Text>
      </View>
      <TVFocusGuideView autoFocus trapFocusUp trapFocusDown style={styles.lines}>
        {lines.map((l) => (l.id === 'name' ? (
          <View key="name" style={styles.name}><Field bare first label="Name" about={sentences(heading, c.rules ? 'Every title that matches is on the channel, also those added to your library later' : undefined)} value={c.title} example={c.rules ? 'Name' : 'Give it a name'}
            change={(title) => setC((now) => ({ ...now, title: title.slice(0, LONGEST_NAME) }))} onFocus={() => setAt('name')} /></View>
        ) : (
          <EditLine key={l.id} label={l.label} value={l.value} here={at === l.id} hint={l.choices ? 'Right leads to the choices' : l.next ? 'Turns it on or off' : undefined} onFocus={() => setAt(l.id)}
            onPress={() => (l.next ? setC(l.next) : choices.current?.focus())} />
        )))}
        <EditLine label="For everyone" value={shared ? 'On' : 'Off'} here={at === 'shared'} hint="Turns it on or off" onFocus={() => setAt('shared')} onPress={() => setShared(!shared)} />
        <View style={styles.save}><Button primary label={busy ? 'Saving…' : 'Save channel'} spoken={sentences('Save channel', count)} onFocus={() => setAt('save')} onPress={save} /></View>
      </TVFocusGuideView>
      <View style={styles.means}><Text style={type.small} numberOfLines={2}>{means ?? ' '}</Text></View>
      {line?.choices ? <Choices key={at} line={line} handle={choices} choose={setC} /> : (
        <View style={styles.posters} aria-hidden>
          {(on ?? []).slice(0, SHOWN).map((t) => <Art key={t.id} art={t.poster ?? t.wide} width={POSTER.width} label={t.title} style={POSTER} />)}
        </View>
      )}
    </View>
  );
}

const EditLine = ({ label, value, hint, here, onFocus, onPress }: { label: string; value: string; hint?: string | undefined; here: boolean; onFocus(): void; onPress(): void }) => (
  <Focusable label={aloud(`${label}: ${value}`)} hint={hint} onFocus={onFocus} onPress={onPress} style={[styles.line, here && styles.here]}>
    <Text style={type.title} numberOfLines={1}>{label}</Text>
    <Text style={[type.small, styles.value]} numberOfLines={1}>{value}</Text>
  </Focusable>
);

/** Two beside each other, and as many below as there are. They move once the focus is further down. */
function Choices({ line, handle, choose }: { line: Line; handle: React.Ref<{ focus(): void }>; choose(c: ChannelDraft): void }) {
  const list = useRef<FlatList>(null);
  const all = line.choices ?? [];
  const rows = useMemo(() => {
    const [apart, rest] = [all.filter((o) => o.apart), all.filter((o) => !o.apart)];
    return [...(apart.length ? [apart] : []), ...Array.from({ length: Math.ceil(rest.length / 2) }, (_, i) => rest.slice(2 * i, 2 * i + 2))];
  }, [all]);
  const stand = useCallback((row: number) => list.current?.scrollToOffset({ offset: STEP * Math.max(0, row - ABOVE), animated: true }), []);
  return (
    <TVFocusGuideView autoFocus trapFocusUp trapFocusDown trapFocusRight style={styles.choices}>
      <FlatList
        ref={list} data={rows} keyExtractor={(_, i) => String(i)} style={StyleSheet.absoluteFill} contentContainerStyle={styles.inside} showsVerticalScrollIndicator={false} scrollEnabled={false}
        initialNumToRender={10} windowSize={3} getItemLayout={(_, index) => ({ length: STEP, offset: STEP * index, index })}
        renderItem={({ item, index }) => (
          <View style={styles.pair}>
            {item.map((o: Choice, i: number) => <Option key={i} choice={o} handle={index || i ? undefined : handle} onFocus={() => stand(index)} onPress={() => choose(o.next)} />)}
          </View>
        )}
      />
    </TVFocusGuideView>
  );
}
function Option({ choice: { label, count, on }, handle, onFocus, onPress }: { choice: Choice; handle: React.Ref<{ focus(): void }> | undefined; onFocus(): void; onPress(): void }) {
  // One that would leave nothing can be seen, and passed over, but not chosen.
  const none = count === 0 && !on;
  return (
    <Focusable label={aloud(facts(label, count !== undefined && titlesOf(count)))} chosen={on} hint={none ? undefined : on ? 'Takes it away' : 'Chooses it'} handle={handle} onFocus={onFocus} onPress={() => !none && onPress()} style={styles.option}>
      <View style={[styles.box, on && styles.ticked]}>{on && <Icon name="check" size={12} color={color.onPrimary} />}</View>
      <Text style={[type.title, styles.label, none && { color: color.muted }]} numberOfLines={1}>{label}</Text>
      {count !== undefined && <Text style={type.small}>{count.toLocaleString()}</Text>}
    </Focusable>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 8 },
  lines: { position: 'absolute', left: PAGE, top: TOP, width: LINES, gap: 2 },
  name: { marginBottom: 6 },
  line: { height: LINE - 2, borderRadius: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  here: { backgroundColor: color.raised },
  value: { flexShrink: 1, textAlign: 'right' },
  save: { flexDirection: 'row', marginTop: 6 },
  means: { position: 'absolute', left: BESIDE, width: WIDTH, top: TOP, height: 36, justifyContent: 'center' },
  choices: { position: 'absolute', left: BESIDE - ROOM, right: 0, top: CHOICES - ROOM, height: screen.height - CHOICES + ROOM },
  inside: { padding: ROOM, paddingBottom: screen.height },
  pair: { flexDirection: 'row', gap: GAP, height: STEP },
  option: { ...OPTION, borderRadius: 8, backgroundColor: color.surface, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { flex: 1 },
  box: { width: 16, height: 16, borderRadius: 4, borderWidth: 1, borderColor: color.outline, alignItems: 'center', justifyContent: 'center' },
  ticked: { backgroundColor: color.primary, borderColor: color.primary },
  posters: { position: 'absolute', left: BESIDE, top: CHOICES, width: WIDTH, flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
});
