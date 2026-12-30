import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useTVEventHandler } from '@amazon-devices/react-native-kepler';
import type { Card, ListCard } from '@jellymind/app-logic';
import { about, playLabel } from '../logic/title.ts';
import type { HomeRow } from '../logic/viewer.ts';
import { Icon } from './icons.tsx';
import { Backdrop, Button, Keep, Message, titles, useDesk } from './parts.tsx';
import { Shelf, SHELF } from './shelf.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

const TOP = 262;
const ACTIONS = 62;
/** Pictures follow once the viewer rests on a card, not while they race along a row. */
const REST_MS = 250;

export interface HomeHandle {
  /** Back to the top. False when it is there already. */
  toTop(): boolean;
  /** To the top, with the focus on the suggestion. */
  start(): void;
}

/** What stands above the rows: the suggestion for today, or whatever has the focus. */
function Billboard({ at, why }: { at: Card | ListCard; why: string | undefined }) {
  const [behind, setBehind] = useState(at);
  useEffect(() => {
    const timer = setTimeout(() => setBehind(at), REST_MS);
    return () => clearTimeout(timer);
  }, [at]);
  const list = 'items' in at;
  const { title, line } = list ? { title: at.title, line: titles(at) } : about(at);
  const ai = !!why?.startsWith('Top pick');
  return (
    <>
      <Backdrop art={'items' in behind ? behind.art[0] : behind.wide} />
      <View style={styles.billboard}>
        {why && <View style={styles.why}>{ai && <Icon name="spark" size={14} color={color.secondary} fill />}<Text style={[type.small, ai && { color: color.secondary }]}>{why}</Text></View>}
        <Text style={type.hero} numberOfLines={2}>{title}</Text>
        <Text style={[type.title, styles.line]} numberOfLines={1}>{line}</Text>
        {!list && <Text style={type.body} numberOfLines={3}>{at.overview}</Text>}
      </View>
    </>
  );
}

const cardsOf = (r: HomeRow | undefined): readonly (Card | ListCard)[] => (!r ? [] : 'cards' in r ? r.cards : r.lists);

export function Home({ handle, shown }: { handle: Ref<HomeHandle>; shown: boolean }) {
  const { viewer, open, play } = useDesk();
  const { hero, heroWhy, rows } = useSyncExternalStore(viewer.subscribe, viewer.home);
  /** The card or list that has the focus. Undefined for the suggestion. */
  const [focused, setFocused] = useState<string>();
  /** Which row it is in, by its id, as rows come and go. */
  const [within, setWithin] = useState<string>();
  const list = useRef<FlatList<HomeRow>>(null);
  /** The row that the list was moved to. */
  const movedTo = useRef<number>(undefined);
  const [visits, setVisits] = useState(0);
  const head = hero ? ACTIONS : 0;
  const to = useCallback((offset: number) => list.current?.scrollToOffset({ offset, animated: true }), []);
  const row = useCallback((index: number, id: string, at: Card | ListCard) => {
    setFocused(at.id);
    setWithin(id);
    movedTo.current = index;
    to(head + SHELF * index);
  }, [head, to]);
  const start = useCallback(() => {
    to(0);
    // New buttons take the focus, as those of a page that opens do.
    setVisits((n) => n + 1);
  }, [to]);
  const place = rows.findIndex((r) => r.id === within);
  const gone = within !== undefined && !cardsOf(rows[place]).some((c) => c.id === focused);
  /** A row that is made anew so that its first card takes the focus, as the one that had it is gone. */
  const [renewed, setRenewed] = useState({ row: '', times: 0 });
  // Something saved on a title's page can put a row above this one, or take this one away.
  useEffect(() => {
    if (!shown || within === undefined) return;
    if (place < 0) {
      setWithin(undefined);
      start();
      return;
    }
    if (place !== movedTo.current) {
      movedTo.current = place;
      list.current?.scrollToOffset({ offset: head + SHELF * place, animated: false });
    }
    if (gone) setRenewed(({ times }) => ({ row: within, times: times + 1 }));
  }, [shown, within, place, gone, head, start]);
  useImperativeHandle(handle, () => ({
    start,
    toTop: () => {
      if (!hero || focused === undefined) return false;
      start();
      return true;
    },
  }), [hero, focused, start]);
  // Cards are made anew after every change, so what is shown is looked up by its id.
  const at = useMemo(() => (focused === undefined ? undefined : rows.flatMap(cardsOf).find((c) => c.id === focused) ?? viewer.card(focused)), [focused, rows, viewer]) ?? hero;
  // Select plays what is in a landscape row, so its page needs another way in.
  const standing = rows[place];
  const plays = !!standing && 'shape' in standing && standing.shape === 'wide';
  useTVEventHandler(({ eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number }) => {
    if (shown && eventType === 'menu' && eventKeyAction !== 1 && focused !== undefined && at && !('items' in at)) open(at);
  });
  const atHero = () => {
    setFocused(undefined);
    setWithin(undefined);
    to(0);
  };
  if (!rows.length && !hero) return <Message>There are no movies or shows in this library yet.</Message>;
  return (
    <View style={StyleSheet.absoluteFill}>
      {at && <Billboard at={at} why={focused === undefined ? heroWhy : plays ? 'Select plays it. The menu button opens its page' : undefined} />}
      <FlatList
        ref={list} data={rows} keyExtractor={(r) => r.id} style={styles.rows} contentContainerStyle={styles.end} showsVerticalScrollIndicator={false} scrollEnabled={false}
        initialNumToRender={3} maxToRenderPerBatch={2} windowSize={5} getItemLayout={(_, index) => ({ length: SHELF, offset: head + SHELF * index, index })}
        ListHeaderComponent={hero ? (
          <View key={visits} style={styles.actions}>
            <Button first primary icon="play" label={playLabel(hero)} onPress={() => play(hero.id)} onFocus={atHero} />
            <Button icon="info" label="Details" onPress={() => open(hero)} onFocus={atHero} />
            <Keep card={hero} onFocus={atHero} />
          </View>
        ) : null}
        extraData={renewed}
        renderItem={({ item, index }) => {
          const again = item.id === renewed.row;
          return <Row key={again ? renewed.times : 0} row={item} index={index} first={again || (!hero && index === 0)} onFocus={row} />;
        }}
      />
    </View>
  );
}
function Row({ row, index, first, onFocus }: { row: HomeRow; index: number; first: boolean; onFocus(index: number, id: string, at: Card | ListCard): void }) {
  const focused = useCallback((at: Card | ListCard) => onFocus(index, row.id, at), [index, row.id, onFocus]);
  return <Shelf row={row} first={first} onFocus={focused} />;
}

const styles = StyleSheet.create({
  billboard: { position: 'absolute', left: PAGE, top: safe.y + 14, width: 470, height: TOP - safe.y - 26, justifyContent: 'flex-end', gap: 7 },
  why: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  line: { color: color.text },
  rows: { position: 'absolute', left: PAGE - ROOM, right: 0, top: TOP, height: screen.height - TOP },
  actions: { height: ACTIONS, flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingLeft: ROOM, paddingTop: 6 },
  end: { paddingBottom: screen.height },
});
