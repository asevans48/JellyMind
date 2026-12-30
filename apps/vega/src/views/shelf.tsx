import { memo, useRef, type ReactElement, type Ref } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import type { Card, ListCard } from '@jellymind/app-logic';
import { placeIn } from '../logic/spoken.ts';
import type { HomeRow, TitleRow } from '../logic/viewer.ts';
import { AllTile, Heading, ListTile, POSTER, PosterCard, useDesk, WIDE, WideCard } from './parts.tsx';
import { PAGE, ROOM, screen, type } from './theme.ts';

const GAP = 14;
interface TrackProps<T> {
  items: readonly T[];
  width: number;
  height: number;
  /** Which one is in view when the row appears. */
  from?: number;
  keyOf(item: T): string;
  draw(item: T, index: number, focused: () => void): ReactElement;
  onFocus?: ((item: T, index: number) => void) | undefined;
}
/**
 * One row that scrolls sideways. Only what is near the screen exists, the focused card moves to the left edge, and the
 * row remembers its card: coming back with Up or Down lands there again, until `Rows` takes a row that was left back to
 * its start, so that it does not stand at its end with only "See all" in view. Right at its end stays there, where Vega would
 * look for something further right in the rows above and below.
 */
export function Track<T>({ items, width, height, from = 0, keyOf, draw, onFocus }: TrackProps<T>) {
  const list = useRef<FlatList<T>>(null);
  const step = width + GAP;
  return (
    <TVFocusGuideView autoFocus trapFocusRight style={{ height: height + 2 * ROOM }}>
      <FlatList
        ref={list} horizontal data={items as T[]} keyExtractor={keyOf} showsHorizontalScrollIndicator={false} scrollEnabled={false} {...(from ? { initialScrollIndex: from } : {})}
        initialNumToRender={8} maxToRenderPerBatch={6} windowSize={5} contentContainerStyle={{ padding: ROOM, paddingRight: screen.width - PAGE - width }} ItemSeparatorComponent={Space}
        getItemLayout={(_, index) => ({ length: step, offset: step * index, index })}
        renderItem={({ item, index }) => draw(item, index, () => {
          list.current?.scrollToOffset({ offset: step * index, animated: true });
          onFocus?.(item, index);
        })}
      />
    </TVFocusGuideView>
  );
}
const Space = () => <View style={{ width: GAP }} />;

/** The same height for every row with cards, so that a list knows where each one is without measuring. */
export const SHELF = 24 + POSTER.height + 2 * ROOM + 16;
const EMPTY = 24 + 44;
export const heightOf = (row: HomeRow): number => ('empty' in row ? EMPTY : SHELF);

/** What the last tile of a row is called among the cards. */
const ALL = 'all of ';
/** Behind a row's last tile is the rest of it. */
export interface AllOf { id: string; title: string; count: number }
export type Tile = Card | ListCard | AllOf;
export const isAll = (t: Tile): t is AllOf => t.id.startsWith(ALL);
export const isList = (t: Tile): t is ListCard => 'items' in t;
/** Everything in a row that can have the focus. */
export function tilesOf(row: HomeRow | undefined): Tile[] {
  if (!row || 'empty' in row) return [];
  if ('lists' in row) return row.lists;
  return row.all ? [...row.cards, { id: `${ALL}${row.id}`, title: row.title, count: row.all }] : row.cards;
}

export interface ShelfProps {
  row: HomeRow;
  onFocus?: ((at: Tile, place: number) => void) | undefined;
  /** The one that has the focus when the row appears, by its place. */
  first?: number | undefined;
  /** For taking the focus back to a tile. */
  hold?: ((id: string) => Ref<{ focus(): void }>) | undefined;
}
/** As on the desktop, a wide card plays and a poster opens the title's page. */
export const Shelf = memo(function Shelf({ row, onFocus, first, hold }: ShelfProps) {
  const { open, go, play } = useDesk();
  if ('empty' in row) return <View style={{ height: EMPTY }}><Heading title={row.title} /><Text style={[type.body, styles.empty]} numberOfLines={1}>{row.empty}</Text></View>;
  const titles: TitleRow | undefined = 'cards' in row ? row : undefined;
  const wide = titles?.shape !== 'poster';
  const tiles = tilesOf(row);
  const press = (card: Card) => {
    if (titles?.opens) go({ name: 'title', id: card.id });
    else if (wide && card.type !== 'Series') play(card.id);
    else open(card);
  };
  return (
    <View style={{ height: SHELF }}>
      <Heading title={row.title} reason={row.reason} ai={titles?.ai ?? false} />
      <Track
        items={tiles} width={wide ? WIDE.width : POSTER.width} height={POSTER.height} from={first ?? 0} keyOf={(t) => t.id} onFocus={onFocus}
        draw={(t, i, focused) => {
          const common = { first: i === first, onFocus: focused, handle: hold?.(t.id) };
          const where = placeIn(i, titles?.all ?? tiles.length, row.title);
          if (isAll(t)) return <AllTile of={row.title} size={wide ? WIDE : POSTER} count={t.count} onPress={() => go({ name: 'row', id: row.id })} {...common} />;
          if (isList(t)) return <ListTile list={t} where={where} onPress={() => go({ name: 'list', id: t.id })} {...common} />;
          return wide ? <WideCard card={t} where={where} opens={titles?.opens} {...(titles?.lines?.[t.id] ? { title: t.title, line: titles.lines[t.id] } : {})} onPress={() => press(t)} {...common} /> : <PosterCard card={t} where={where} onPress={() => press(t)} {...common} />;
        }}
      />
    </View>
  );
});
const styles = StyleSheet.create({ empty: { paddingLeft: ROOM, paddingTop: 6 } });
