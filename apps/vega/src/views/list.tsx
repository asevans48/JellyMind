import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import type { Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { Search } from '../logic/search.ts';
import { about } from '../logic/title.ts';
import { Field } from './field.tsx';
import { Grid } from './grid.tsx';
import { Message, titlesOf, useDesk } from './parts.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, PAGE, safe, type } from './theme.ts';
import { heightOf, Understood } from './understood.tsx';

const TOP = 112;
/** Under the line that says how it was narrowed. */
const NARROWED = 132;
/** Fewer than this are on the screen all at once. */
const FEW = 6;

/** Titles under a heading, with what the focused one is, and a way to see only some of them. */
function Cards({ title, cards, wide = false }: { title: string; cards: readonly Card[]; wide?: boolean }) {
  const { viewer } = useDesk();
  const [focused, setFocused] = useState<Card>();
  const now = useRef(cards);
  now.current = cards;
  const search = useMemo(() => new Search(viewer.seekerIn(() => now.current)), [viewer]);
  useEffect(() => () => search.close(), [search]);
  const s = useSyncExternalStore(search.subscribe, search.state);
  const [words, setWords] = useState('');
  const field = useRef<{ focus(): void }>(null);
  // Until there is an answer, all of them stay.
  const found = s.phase === 'done' ? [...s.titles, ...s.episodes] : undefined;
  const shown = useMemo(() => {
    if (!found) return cards;
    // One that is saved or watched on the way shows that.
    const byId = new Map(cards.map((c) => [c.id, c]));
    return found.flatMap((m) => byId.get(m.card.id) ?? []);
  }, [cards, s.phase, s.titles, s.episodes]);
  const sections = useMemo(() => [{ wide, items: shown.map((card) => ({ card })) }], [shown, wide]);
  const { title: name, line } = focused ? about(focused) : { title: '', line: '' };
  const how = s.phase === 'quick' ? 'Looking…' : found ? s.thinking ? 'Reading your request…' : `${titlesOf(shown.length)} of ${cards.length.toLocaleString()} for “${s.text}”. ${s.how}` : undefined;
  useAnnounced(found && !s.thinking ? how : undefined);
  const narrow = () => {
    // What has the focus can go away with the titles that do not fit.
    field.current?.focus();
    setWords('');
    if (search.narrows) search.narrow(words);
    else search.look(words, true);
  };
  const top = found ? NARROWED + heightOf(s.chips, ['Show all']) : TOP;
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <View style={styles.top}>
          <Text style={[type.large, styles.title]} numberOfLines={1}>{title}</Text>
          {/* What lies below reaches further to the right, and Right would lead there. */}
          {cards.length > FEW && (
            <TVFocusGuideView trapFocusRight style={styles.narrow}>
              <Field bare handle={field} label="Narrow these down" about="Such as: only unwatched, under 2 hours" value={words} example="Narrow these down" change={setWords} done={narrow} onFocus={() => setFocused(undefined)} />
            </TVFocusGuideView>
          )}
        </View>
        <Text style={type.body} numberOfLines={1}><Text style={{ color: color.text }}>{name || ' '}</Text>{line && `   ${line}`}</Text>
        {how && <Text style={type.small} numberOfLines={1}>{how}</Text>}
      </View>
      {found && (
        <Understood chips={s.chips} top={NARROWED} onFocus={() => setFocused(undefined)}
          take={(plan) => {
            field.current?.focus();
            // Without the last of them these are all of the titles, and not what was found for some words.
            if (s.chips.length > 1) search.without(plan);
            else search.look('');
          }}
          all={() => {
            field.current?.focus();
            search.look('');
          }} />
      )}
      {shown.length ? <Grid first sections={sections} top={top} onFocus={setFocused} />
        : <Text style={[type.body, styles.none, { top: top + 8 }]}>None of these fit. Take something away, or try other words.</Text>}
    </View>
  );
}

/** A playlist or collection. */
export function ListPage({ id }: { id: string }) {
  const { viewer } = useDesk();
  const [cards, setCards] = useState<Card[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => void viewer.listItems(id).then(setCards, (e: unknown) => setProblem(explain(e))), [id, viewer]);
  if (!cards?.length) return <Message>{problem || (cards ? 'There is nothing in this list.' : 'Loading…')}</Message>;
  return <Cards title={viewer.list(id)?.title ?? ''} cards={cards} />;
}

/** Everything in a row of Home or of My list. */
export function RowPage({ id }: { id: string }) {
  const { viewer } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const row = useMemo(() => viewer.row(id), [viewer, id, home]);
  if (!row?.cards.length) return <Message>There is nothing here any more.</Message>;
  return <Cards title={row.title} cards={row.cards} wide={row.shape === 'wide'} />;
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 10, gap: 6 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 20, height: 38 },
  title: { flexShrink: 1 },
  narrow: { width: 190 },
  none: { position: 'absolute', left: PAGE, right: safe.x },
});
