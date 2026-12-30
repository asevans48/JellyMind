import { memo, useRef, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import type { ListRow, HomeRow } from '../logic/viewer.ts';
import { Heading, ListTile, POSTER, PosterCard, useDesk, WIDE, WideCard } from './parts.tsx';
import { PAGE, ROOM, screen } from './theme.ts';
import type { Card, ListCard } from '@jellymind/app-logic';

const GAP = 14;
interface TrackProps<T> {
  items: readonly T[];
  width: number;
  height: number;
  keyOf(item: T): string;
  draw(item: T, index: number, focused: () => void): ReactElement;
  onFocus?: ((item: T, index: number) => void) | undefined;
}
/**
 * One row that scrolls sideways. Only what is near the screen exists, the focused card moves to the left edge, and the
 * row remembers its card: coming back with Up or Down lands there again. Right at its end stays there, where Vega would
 * look for something further right in the rows above and below.
 */
export function Track<T>({ items, width, height, keyOf, draw, onFocus }: TrackProps<T>) {
  const list = useRef<FlatList<T>>(null);
  const step = width + GAP;
  return (
    <TVFocusGuideView autoFocus trapFocusRight style={{ height: height + 2 * ROOM }}>
      <FlatList
        ref={list} horizontal data={items as T[]} keyExtractor={keyOf} showsHorizontalScrollIndicator={false} scrollEnabled={false}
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

/** The same height for every row, so that the list knows where each one is without measuring. */
export const SHELF = 24 + POSTER.height + 2 * ROOM + 16;

export interface ShelfProps { row: HomeRow; onFocus?: ((at: Card | ListCard) => void) | undefined; first?: boolean }
export const isLists = (row: HomeRow): row is ListRow => 'lists' in row;
/** As on the desktop, a wide card plays and a poster opens the title's page. */
export const Shelf = memo(function Shelf({ row, onFocus, first = false }: ShelfProps) {
  const { open, go, play } = useDesk();
  const lists = isLists(row);
  return (
    <View style={{ height: SHELF }}>
      <Heading title={row.title} reason={row.reason} ai={!lists && (row.ai ?? false)} />
      {lists ? (
        <Track items={row.lists} width={WIDE.width} height={POSTER.height} keyOf={(l) => l.id} onFocus={(l) => onFocus?.(l)}
          draw={(l, _, focused) => <ListTile list={l} onPress={() => go({ name: 'list', id: l.id })} onFocus={focused} />} />
      ) : row.shape === 'wide' ? (
        <Track items={row.cards} width={WIDE.width} height={POSTER.height} keyOf={(c) => c.id} onFocus={(c) => onFocus?.(c)}
          draw={(c, i, focused) => <WideCard card={c} first={first && i === 0} onPress={() => (c.type === 'Series' ? open(c) : play(c.id))} onFocus={focused} />} />
      ) : (
        <Track items={row.cards} width={POSTER.width} height={POSTER.height} keyOf={(c) => c.id} onFocus={(c) => onFocus?.(c)}
          draw={(c, i, focused) => <PosterCard card={c} first={first && i === 0} onPress={() => open(c)} onFocus={focused} />} />
      )}
    </View>
  );
});
