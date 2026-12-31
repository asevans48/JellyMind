import { useMemo, useRef } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import type { Card } from '@jellymind/app-logic';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { placeIn } from '../logic/spoken.ts';
import { useDesk, Heading, POSTER, PosterCard, WideCard } from './parts.tsx';
import { color, PAGE, ROOM, screen, type } from './theme.ts';

const GAP = 18;
const HEADING = 24;
/** A line of text under a poster. */
const TEXT = 16;

export interface Section {
  /** Above its first cards. */
  title?: string;
  /** Landscape cards. Select plays what is on them, as in the rows of Home. */
  wide?: boolean;
  /** Names under the posters too, for a page where names are what is looked for. */
  named?: boolean;
  items: readonly { card: Card; why?: string }[];
}
type Line = { key: string; height: number; offset: number; section: Section } & ({ heading: string } | { from: number; upTo: number });

const across = (s: Section) => (s.wide ? 3 : 6);
const heightOf = (s: Section) => (s.wide ? POSTER.height + 8 : POSTER.height + (s.named ? 8 + TEXT * (s.items.some((i) => i.why) ? 4 : 2) : 0)) + GAP;
/** The lines of a grid, with the place of each, so that the list need not measure them. */
function linesOf(sections: readonly Section[]): Line[] {
  const lines: Line[] = [];
  let offset = 0;
  const add = (line: { key: string; height: number; section: Section } & ({ heading: string } | { from: number; upTo: number })) => {
    lines.push({ ...line, offset });
    offset += line.height;
  };
  for (const [s, section] of sections.entries()) {
    if (section.title && section.items.length) add({ key: `${s}`, height: HEADING, section, heading: section.title });
    for (let from = 0; from < section.items.length; from += across(section)) add({ key: `${s} ${from}`, height: heightOf(section), section, from, upTo: from + across(section) });
  }
  return lines;
}

/** Cards from left to right and on down the page. The line with the focus is always the first one that is seen. */
export function Grid({ sections, top, first = false, onFocus, select, hint, hold }: { sections: readonly Section[]; top: number; /** Has the focus when the page opens. */ first?: boolean; onFocus?(card: Card, why?: string): void; /** What Select does with a poster, where that is not to open its page. `hint` says it. */ select?(card: Card, place: number): void; hint?: string; /** For taking the focus to a poster, by its place. */ hold?(place: number, h: { focus(): void } | null): void }) {
  const { open, play } = useDesk();
  const list = useRef<FlatList<Line>>(null);
  const lines = useMemo(() => linesOf(sections), [sections]);
  const start = lines.findIndex((l) => 'from' in l);
  return (
    // From elsewhere on the page the focus comes to its first card, or to the one it had, and not to the nearest.
    <TVFocusGuideView autoFocus style={[styles.grid, { top, height: screen.height - top }]}>
      <FlatList
        ref={list} data={lines} keyExtractor={(l) => l.key} style={StyleSheet.absoluteFill} contentContainerStyle={styles.end}
        showsVerticalScrollIndicator={false} scrollEnabled={false} initialNumToRender={3} windowSize={5} getItemLayout={(_, index) => ({ length: lines[index]?.height ?? 0, offset: lines[index]?.offset ?? 0, index })}
        renderItem={({ item: line, index }) => {
          if ('heading' in line) return <Heading title={line.heading} />;
          const { section, from, upTo, height } = line;
          // Its heading comes along.
          const above = lines[index - 1];
          const offset = above && 'heading' in above ? above.offset : line.offset;
          return (
            <View style={[styles.line, { height }]}>
              {section.items.slice(from, upTo).map(({ card, why }, i) => {
                const common = {
                  card, where: [why, placeIn(from + i, section.items.length, section.title)].filter(Boolean).join('. '), first: first && index === start && i === 0,
                  onFocus: () => {
                    list.current?.scrollToOffset({ offset, animated: true });
                    onFocus?.(card, why);
                  },
                };
                // By its place: when a title leaves the list, the focus stays where it was.
                if (section.wide) return <WideCard key={i} {...common} onPress={() => (card.type === 'Series' ? open(card) : play(card.id))} />;
                return (
                  <View key={i} style={{ width: POSTER.width }}>
                    <PosterCard {...common} hint={hint} handle={hold && ((h) => hold(from + i, h))} onPress={() => (select ? select(card, from + i) : open(card))} />
                    {section.named && <Text style={[type.small, styles.name]} numberOfLines={2}>{card.title}</Text>}
                    {section.named && why && <Text style={type.small} numberOfLines={2}>{why}</Text>}
                  </View>
                );
              })}
            </View>
          );
        }}
      />
    </TVFocusGuideView>
  );
}
const styles = StyleSheet.create({
  grid: { position: 'absolute', left: PAGE - ROOM, right: 0 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: GAP, paddingLeft: ROOM, paddingTop: ROOM },
  end: { paddingBottom: screen.height },
  name: { marginTop: 8, color: color.text },
});
