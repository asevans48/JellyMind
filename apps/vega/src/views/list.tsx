import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { about } from '../logic/title.ts';
import { Grid } from './grid.tsx';
import { Message, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

const TOP = 112;

/** Titles under a heading, with what the focused one is. */
function Cards({ title, cards, wide = false }: { title: string; cards: readonly Card[]; wide?: boolean }) {
  const [focused, setFocused] = useState<Card>();
  const sections = useMemo(() => [{ wide, items: cards.map((card) => ({ card })) }], [cards, wide]);
  const { title: name, line } = focused ? about(focused) : { title: '', line: '' };
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <Text style={type.large} numberOfLines={1}>{title}</Text>
        <Text style={type.body} numberOfLines={1}><Text style={{ color: color.text }}>{name}</Text>{line && `   ${line}`}</Text>
      </View>
      <Grid first sections={sections} top={TOP} onFocus={setFocused} />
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

const styles = StyleSheet.create({ head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 8 } });
