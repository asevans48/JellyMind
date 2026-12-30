import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useTVEventHandler } from '@amazon-devices/react-native-kepler';
import type { Card } from '@jellymind/app-logic';
import { alsoIn, whereTo, type Stood } from '../logic/places.ts';
import { about } from '../logic/title.ts';
import type { HomeRow } from '../logic/viewer.ts';
import { Icon } from './icons.tsx';
import { Backdrop, titles, useDesk } from './parts.tsx';
import { heightOf, isAll, isList, Shelf, tilesOf, type Tile } from './shelf.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

const TOP = 262;
/** Pictures follow once the viewer rests on a card, not while they race along a row. */
const REST_MS = 250;
/** How often, and how many times, the focus is sent to where it belongs after the rows changed. Vega first has to draw them. */
const [AGAIN_MS, TIMES] = [80, 10];
/** A row that was left goes back to its start after this. Not at once: whoever comes straight back finds their card. */
const LEFT_MS = 400;
/** By then a card that is near the screen would have been drawn. */
const DRAWN = 4;

export interface RowsHandle {
  /** Back to the top. False when it is there already. */
  toTop(): boolean;
  /** To the top, with the focus on what stands there first. */
  start(): void;
}

/** What stands above the rows: whatever has the focus, or what the page begins with. */
function Billboard({ at, why }: { at: Tile; why: string | undefined }) {
  const [behind, setBehind] = useState(at);
  useEffect(() => {
    const timer = setTimeout(() => setBehind(at), REST_MS);
    return () => clearTimeout(timer);
  }, [at]);
  const { title, line } = isAll(at) ? { title: at.title, line: `All ${at.count.toLocaleString()} titles` } : isList(at) ? { title: at.title, line: titles(at) } : about(at);
  const ai = !!why?.startsWith('Top pick');
  return (
    <>
      <Backdrop art={isAll(behind) ? undefined : isList(behind) ? behind.art[0] : behind.wide} />
      <View style={styles.billboard}>
        {why && <View style={styles.why}>{ai && <Icon name="spark" size={14} color={color.secondary} fill />}<Text style={[type.small, ai && { color: color.secondary }]}>{why}</Text></View>}
        <Text style={type.hero} numberOfLines={2}>{title}</Text>
        <Text style={[type.title, styles.line]} numberOfLines={1}>{line}</Text>
        {'overview' in at && <Text style={type.body} numberOfLines={3}>{at.overview}</Text>}
      </View>
    </>
  );
}

export interface RowsProps {
  rows: readonly HomeRow[];
  shown: boolean;
  handle?: Ref<RowsHandle> | undefined;
  /** What the page begins with, and why. */
  hero?: Card | undefined;
  heroWhy?: string | undefined;
  /** Its buttons, above the first row. They call `atHead` when they get the focus. */
  head?: { height: number; draw(atHead: () => void): ReactElement } | undefined;
  /** Instead of `hero`, while no card has the focus. */
  blank?: ReactNode;
}

/** A page of rows, below the title that has the focus. Keeps the focus where it belongs when the rows change. */
export function Rows({ rows, shown, handle, hero, heroWhy, head, blank }: RowsProps) {
  const { viewer, open } = useDesk();
  /** The card or list that has the focus. Undefined for the head. */
  const [focused, setFocused] = useState<string>();
  /** Which row it is in, by its id, as rows come and go. */
  const [within, setWithin] = useState<string>();
  /** The same with its place, for when it is gone. What Vega does by itself is not counted. */
  const stood = useRef<Stood>(undefined);
  /** The focus is on its way to this tile. Whatever gets it meanwhile was not chosen by the viewer. */
  const wanted = useRef<string>(undefined);
  const covered = useRef(!shown);
  const [renewed, setRenewed] = useState({ row: '', place: 0, times: 0 });
  const [visits, setVisits] = useState(0);
  const list = useRef<FlatList<HomeRow>>(null);
  const handles = useMemo(() => new Map<string, { focus(): void }>(), []);
  const headHeight = head?.height ?? 0;
  const offsets = useMemo(() => {
    let at = headHeight;
    return rows.map((r) => (at += heightOf(r)) - heightOf(r));
  }, [rows, headHeight]);
  const lines = useMemo(() => rows.map((r) => ({ id: r.id, items: tilesOf(r) })), [rows]);
  const to = useCallback((offset: number, animated = true) => list.current?.scrollToOffset({ offset, animated }), []);

  const stand = useCallback((index: number, row: string, at: Tile, place: number) => {
    if (covered.current || (wanted.current !== undefined && wanted.current !== `${row} ${at.id}`)) return;
    wanted.current = undefined;
    const card = { id: at.id, seriesId: 'seriesId' in at ? at.seriesId : undefined };
    stood.current = { row, at: index, card, place, also: alsoIn(lines, row, card) };
    setFocused(at.id);
    setWithin(row);
    to(offsets[index] ?? 0);
  }, [offsets, lines, to]);
  const atHead = useCallback(() => {
    if (covered.current || wanted.current !== undefined) return;
    stood.current = undefined;
    setFocused(undefined);
    setWithin(undefined);
    to(0);
  }, [to]);
  const start = useCallback(() => {
    stood.current = wanted.current = undefined;
    setFocused(undefined);
    setWithin(undefined);
    to(0);
    // New buttons take the focus, as those of a page that opens do.
    setVisits((n) => n + 1);
  }, [to]);

  // After a film, or a change made elsewhere, a card can be in another place, in another row, or gone.
  useEffect(() => {
    if (!shown) {
      covered.current = true;
      return undefined;
    }
    const back = covered.current;
    covered.current = false;
    const from = stood.current;
    if (!from) return undefined;
    const target = whereTo(lines, from);
    if (!target) {
      start();
      return undefined;
    }
    const index = rows.findIndex((r) => r.id === target.row);
    const place = tilesOf(rows[index]).findIndex((t) => t.id === target.card);
    if (!back && target.row === from.row && target.card === from.card.id && index === from.at && place === from.place) {
      stood.current = { ...from, also: alsoIn(lines, from.row, from.card) };
      return undefined;
    }
    const key = `${target.row} ${target.card}`;
    wanted.current = key;
    if (index !== from.at) to(offsets[index] ?? 0, false);
    let times = 0;
    const timer = setInterval(() => {
      // It landed, or the viewer has pressed a key and is on the way elsewhere.
      if (wanted.current !== key) return clearInterval(timer);
      times++;
      handles.get(key)?.focus();
      if (times === DRAWN && !handles.has(key)) setRenewed((r) => ({ row: target.row, place, times: r.times + 1 }));
      if (times < TIMES) return undefined;
      wanted.current = undefined;
      return clearInterval(timer);
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [shown, rows, lines, offsets, handles, start, to]);

  useImperativeHandle(handle, () => ({
    start,
    toTop: () => {
      if (!head || focused === undefined) return false;
      start();
      return true;
    },
  }), [head, focused, start]);
  const standing = rows.find((r) => r.id === within);
  // Cards are made anew after every change, so what is shown is looked up by its id.
  const at = useMemo(() => (focused === undefined ? undefined : tilesOf(standing).find((c) => c.id === focused) ?? viewer.card(focused)), [focused, standing, viewer]);
  // Select plays what is in a landscape row, so its page needs another way in.
  const plays = !!at && 'type' in at && at.type !== 'Series' && !!standing && 'cards' in standing && standing.shape === 'wide' && !standing.opens;
  useTVEventHandler(({ eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number }) => {
    if (!shown || eventKeyAction === 1) return;
    wanted.current = undefined;
    if (eventType === 'menu' && at && 'type' in at) open(at);
  });
  const extra = useMemo(() => ({ renewed, within }), [renewed, within]);
  const above = at ?? hero;
  const begins = rows.findIndex((r) => !('empty' in r));
  return (
    <View style={StyleSheet.absoluteFill}>
      {above ? <Billboard at={above} why={!at ? heroWhy : plays ? 'Select plays it. The menu button opens its page' : undefined} /> : <View style={styles.billboard}>{blank}</View>}
      <FlatList
        ref={list} data={rows as HomeRow[]} keyExtractor={(r) => r.id} style={styles.rows} contentContainerStyle={styles.end} showsVerticalScrollIndicator={false} scrollEnabled={false}
        initialNumToRender={3} maxToRenderPerBatch={2} windowSize={5} getItemLayout={(_, index) => ({ length: rows[index] ? heightOf(rows[index]) : 0, offset: offsets[index] ?? 0, index })}
        ListHeaderComponent={head ? <View key={visits} style={[styles.head, { height: head.height }]}>{head.draw(atHead)}</View> : null}
        extraData={extra}
        renderItem={({ item, index }) => {
          const again = item.id === renewed.row;
          return <Row key={again ? renewed.times : 0} row={item} index={index} first={again ? renewed.place : !head && index === begins ? 0 : undefined} within={item.id === within} onFocus={stand} handles={handles} />;
        }}
      />
    </View>
  );
}
interface RowProps { row: HomeRow; index: number; first: number | undefined; /** The focus is in it, or returns to it. */ within: boolean; onFocus(index: number, row: string, at: Tile, place: number): void; handles: Map<string, { focus(): void }> }
function Row({ row, index, first, within, onFocus, handles }: RowProps) {
  const place = useRef(first ?? 0);
  /** How many times it went back to its start. It is made anew for that, as Vega remembers the card that had the focus. */
  const [starts, setStarts] = useState(0);
  useEffect(() => {
    if (within || !place.current) return undefined;
    const timer = setTimeout(() => {
      place.current = 0;
      setStarts((n) => n + 1);
    }, LEFT_MS);
    return () => clearTimeout(timer);
  }, [within]);
  const focused = useCallback((at: Tile, n: number) => {
    place.current = n;
    onFocus(index, row.id, at, n);
  }, [index, row.id, onFocus]);
  const hold = useCallback((id: string) => (h: { focus(): void } | null) => {
    if (h) handles.set(`${row.id} ${id}`, h);
    else handles.delete(`${row.id} ${id}`);
  }, [row.id, handles]);
  return <Shelf key={starts} row={row} first={starts ? undefined : first} onFocus={focused} hold={hold} />;
}

const styles = StyleSheet.create({
  billboard: { position: 'absolute', left: PAGE, top: safe.y + 14, width: 470, height: TOP - safe.y - 26, justifyContent: 'flex-end', gap: 7 },
  why: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  line: { color: color.text },
  rows: { position: 'absolute', left: PAGE - ROOM, right: 0, top: TOP, height: screen.height - TOP },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingLeft: ROOM, paddingTop: 6 },
  end: { paddingBottom: screen.height },
});
