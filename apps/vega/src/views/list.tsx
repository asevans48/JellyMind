import { useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import type { Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { about } from '../logic/title.ts';
import { Message, POSTER, PosterCard, useDesk } from './parts.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

const ACROSS = 6;
const GAP = 18;
const STEP = POSTER.height + GAP;
const TOP = 112;

/** A playlist or collection: its titles, and what the focused one is. */
export function ListPage({ id }: { id: string }) {
  const { viewer, open } = useDesk();
  const [cards, setCards] = useState<Card[]>();
  const [focused, setFocused] = useState<Card>();
  const [problem, setProblem] = useState('');
  const grid = useRef<FlatList<Card>>(null);
  useEffect(() => void viewer.listItems(id).then(setCards, (e: unknown) => setProblem(explain(e))), [id, viewer]);
  if (!cards?.length) return <Message>{problem || (cards ? 'There is nothing in this list.' : 'Loading…')}</Message>;
  const { title, line } = focused ? about(focused) : { title: '', line: '' };
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <Text style={type.large} numberOfLines={1}>{viewer.list(id)?.title ?? ''}</Text>
        <Text style={type.body} numberOfLines={1}><Text style={{ color: color.text }}>{title}</Text>{line && `   ${line}`}</Text>
      </View>
      <FlatList
        ref={grid} data={cards} numColumns={ACROSS} keyExtractor={(c, i) => `${c.id}-${i}`} style={styles.grid} columnWrapperStyle={styles.across} contentContainerStyle={styles.end}
        showsVerticalScrollIndicator={false} scrollEnabled={false} initialNumToRender={3} windowSize={5}
        renderItem={({ item, index }) => (
          <PosterCard card={item} first={index === 0} onPress={() => open(item)} onFocus={() => {
            setFocused(item);
            grid.current?.scrollToOffset({ offset: Math.floor(index / ACROSS) * STEP, animated: true });
          }} />
        )}
      />
    </View>
  );
}
const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 8 },
  grid: { position: 'absolute', left: PAGE - ROOM, right: 0, top: TOP, height: screen.height - TOP },
  across: { alignItems: 'flex-start', gap: GAP, paddingLeft: ROOM, paddingTop: ROOM, height: STEP },
  end: { paddingBottom: screen.height / 2 },
});
