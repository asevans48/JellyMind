import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView, useTVEventHandler } from '@amazon-devices/react-native-kepler';
import { facts, guideCells, leavesOut, nothingOn, progress, whyFits } from '@jellymind/app-logic';
import type { ChannelCard, ChannelPage, ChannelSearch } from '@jellymind/viewer';
import { explain } from '../logic/problems.ts';
import { aloud } from '../logic/spoken.ts';
import { Field } from './field.tsx';
import { Icon } from './icons.tsx';
import { Button, Message, Nothing, Progress, titlesOf, useDesk } from './parts.tsx';
import { Focusable, standing as stands } from './remote.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

/** What is on, and the next few. As many as can be read from across the room. */
const CELLS = 4;
const GAP = 12;
const CELL = { width: (screen.width - PAGE - safe.x - (CELLS - 1) * GAP) / CELLS, height: 134 };
/** At the end of the viewer's own, instead of a part of what comes last. */
const CHANGE = 44;
const ROW = 26 + CELL.height + 2 * ROOM + 8;
const TOP = 134;
const MINUTE = 60_000;
/** A letter can follow at any moment. */
const PAUSE_MS = 300;
/** How often the focus is sent to a row that Vega has yet to draw. It has to be there this often in a row: Vega may move it once more. */
const [AGAIN_MS, LANDED] = [80, 3];

/** Two rows fit. The one with the focus comes first, except for the last, which has the one before it above. */
const offsetOf = (index: number, count: number) => ROW * Math.max(0, Math.min(index, count - 2));

/** Its place along a row, whatever stands before it. */
const CHANGING = -1;

type Fit = ChannelSearch['fits'][number];
type Entry = ChannelPage['lineup'][number];
interface RowProps {
  card: ChannelCard;
  page: ChannelPage | undefined;
  now: number;
  fit: Fit | undefined;
  first: boolean;
  press(page: ChannelPage, entry: Entry): void;
  /** Only for one that the viewer may rename or delete. */
  change?: (() => void) | undefined;
  onFocus(place: number): void;
  hold(h: { focus(): void } | null): void;
}
function GuideRow({ card, page, now, fit, first, press, change, onFocus, hold }: RowProps) {
  const { channel } = card;
  const called = aloud(facts(channel.title, leavesOut(channel)));
  const cells = page ? guideCells(page.lineup.slice(0, CELLS), now) : [];
  const state = card.current ? (page?.lineup[0]?.position ? 'Watching' : 'Watched last') : titlesOf(card.count);
  return (
    <View style={{ height: ROW }}>
      <View style={styles.name}>
        {card.automatic && <Icon name="spark" size={14} color={color.secondary} fill />}
        <Text style={[type.medium, styles.shrinks, card.current && { color: color.primary }]} numberOfLines={1}>{channel.title}</Text>
        <Text style={[type.small, styles.shrinks]} numberOfLines={1}>{facts(state, card.shared && 'Shared', leavesOut(channel), fit && whyFits(fit))}</Text>
      </View>
      <TVFocusGuideView autoFocus trapFocusRight style={styles.cells}>
        {/* One that waits is the same one that plays later. Made anew while it has the focus, Vega would show the ring on it and no key would lead away. */}
        {(cells.length ? cells : [undefined]).map((c, i) => (
          // By its place: what is on changes, and the focus stays.
          <Focusable
            key={i} first={first && i === 0} handle={i ? undefined : hold} onFocus={() => onFocus(i)} onPress={() => page && c && press(page, c.entry)} hint={c && "Plays the channel from here. The menu button opens the title's page"}
            label={!c ? `${called}. ${page ? nothingOn(page) : 'Loading'}` : aloud(i ? `${facts(c.name, c.more, c.when)}. ${channel.title}` : `${called}. On now: ${facts(c.name, c.more, c.when, c.part && `${c.part.left} left`)}`)}
            style={c ? [styles.cell, i === 0 && styles.on, !!change && i === CELLS - 1 && styles.last] : [styles.cell, styles.whole, !!change && styles.less]}
          >
            {c ? (
              <>
                <Text style={type.small} numberOfLines={1}>{c.when}</Text>
                <Text style={type.title} numberOfLines={2}>{c.name}</Text>
                <Text style={type.small} numberOfLines={2}>{c.more}</Text>
                {i === 0 && (
                  <View style={styles.foot}>
                    <Text style={[type.small, { color: color.primary }]} numberOfLines={1}>{facts('On now', c.part && `${c.part.left} left`)}</Text>
                    {c.part && <Progress value={progress(c.entry)} />}
                  </View>
                )}
              </>
            ) : <Text style={type.body} numberOfLines={2}>{page ? nothingOn(page) : 'Loading…'}</Text>}
          </Focusable>
        ))}
        {change && (
          <Focusable key="change" label={`Change ${channel.title}`} hint="Gives it another name, changes what is on it, or deletes it" onPress={change} onFocus={() => onFocus(CHANGING)} style={[styles.cell, styles.change]}>
            <Icon name="more" size={20} color={color.text} />
          </Focusable>
        )}
      </TVFocusGuideView>
    </View>
  );
}

/** What each channel plays now and next, as in the page of a TV guide. `at` is the channel to begin with. */
export function Guide({ at, shown }: { at?: string | undefined; shown: boolean }) {
  const { viewer, play, go } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const [all, setAll] = useState<ChannelCard[]>();
  const [pages, setPages] = useState<ReadonlyMap<string, ChannelPage>>(new Map());
  const [problem, setProblem] = useState('');
  const [text, setText] = useState('');
  const [found, setFound] = useState<ChannelSearch & { text: string }>();
  /** Which channel has the focus, and how far along its row. What stands there can change. */
  const [standing, setStanding] = useState<{ id: string; place: number }>();
  const [now, setNow] = useState(Date.now);
  /** The channel the focus belongs to when the page is shown again. */
  const wanted = useRef(at);
  /** The one that has it now. */
  const here = useRef<string>(undefined);
  /** Which row it was, for when it is deleted. */
  const was = useRef<number>(undefined);
  const field = useRef<{ focus(): void }>(null);
  const list = useRef<FlatList>(null);
  const handles = useMemo(() => new Map<string, { focus(): void }>(), []);
  useEffect(() => {
    if (!shown) return undefined;
    let current = true;
    void (async () => {
      const channels = await viewer.channels();
      if (!current) return;
      setAll(channels);
      setNow(Date.now());
      // One row after the other, from the top. What was there stays until its row is read again.
      for (const { channel: { id } } of channels) {
        const page = await viewer.channel(id, CELLS);
        if (!current) return;
        if (page) setPages((p) => new Map(p).set(id, page));
      }
    })().catch((e: unknown) => current && setProblem(explain(e)));
    const timer = setInterval(() => setNow(Date.now()), MINUTE);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [viewer, home, shown]);

  const words = text.trim();
  useEffect(() => {
    if (!words) {
      setFound(undefined);
      return undefined;
    }
    let current = true;
    const timer = setTimeout(() => {
      viewer.findChannels(words).then((f) => current && setFound({ ...f, text: words }), (e: unknown) => current && setProblem(explain(e)));
    }, PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [words, all, viewer]);
  const rows = useMemo(() => {
    // One that was just deleted is on the list until that is read again.
    const cards = (all ?? []).filter((c) => c.automatic || viewer.kept(c.channel.id));
    return found ? found.fits.flatMap((fit) => cards.filter((c) => c.channel.id === fit.id).map((card) => ({ card, fit }))) : cards.map((card) => ({ card, fit: undefined as Fit | undefined }));
  }, [all, found, viewer, shown]);

  // Back from a channel, or here with a new one: to its row, wherever that is by now.
  useEffect(() => {
    if (!shown || wanted.current === undefined || !all) return undefined;
    let index = rows.findIndex((r) => r.card.channel.id === wanted.current);
    if (index < 0 && was.current !== undefined && rows.length) index = Math.min(was.current, rows.length - 1);
    const id = rows[index]?.card.channel.id;
    if (id === undefined) {
      // One that was just made comes with the next reading of the list.
      if (was.current === undefined) return undefined;
      wanted.current = undefined;
      const timer = setTimeout(() => field.current?.focus(), 2 * AGAIN_MS);
      return () => clearTimeout(timer);
    }
    wanted.current = id;
    list.current?.scrollToOffset({ offset: offsetOf(index, rows.length), animated: false });
    // For as long as it takes: on a slow device the row may be drawn after a second or two. A key of the viewer's ends it.
    let landed = 0;
    const timer = setInterval(() => {
      landed = here.current === id ? landed + 1 : 0;
      if (wanted.current !== id || landed > LANDED) return clearInterval(timer);
      return landed ? undefined : handles.get(id)?.focus();
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [rows, all, shown, handles]);
  useEffect(() => {
    if (!shown) here.current = undefined;
  }, [shown]);
  /** Something else than a row has the focus. */
  const above = () => {
    here.current = undefined;
    setStanding(undefined);
  };
  const page = standing && pages.get(standing.id);
  const focused = page && guideCells(page.lineup.slice(0, CELLS), now)[standing.place];
  useTVEventHandler(({ eventType, eventKeyAction }: { eventType: string; eventKeyAction?: number }) => {
    if (!shown || eventKeyAction === 1) return;
    // A key that comes while nothing has the focus yet does not say where the viewer wants to be.
    if (stands.holds()) wanted.current = undefined;
    if (eventType === 'menu' && focused) go({ name: 'title', id: focused.entry.seriesId ?? focused.entry.id });
  });
  const fits = found && rows.length ? `${rows.length} ${rows.length === 1 ? 'channel fits' : 'channels fit'} “${found.text}”${rows.length === 1 ? '' : ', best first'}` : '';
  useAnnounced(problem || fits);
  const press = useCallback(({ channel }: ChannelPage, { id, round }: Entry) => {
    wanted.current = channel.id;
    play(id, false, { id: channel.id, round, title: channel.title });
  }, [play]);

  const make = () => go({ name: 'edit-channel' });

  if (!all) return <Message>{problem || 'Loading…'}</Message>;
  if (!all.length || (!rows.length && !found)) return <Nothing text="There are no channels yet. “Make a channel from this”, beside a search, or “Start a channel from this”, under More on the page of a movie or show, makes one that fills itself with titles like it."><Button icon="plus" label="New channel" hint="Makes one from rules, such as its genres" onPress={make} /></Nothing>;
  const changing = standing?.place === CHANGING ? rows.find((r) => r.card.channel.id === standing.id) : undefined;
  const line = changing ? `Rename, change or delete ${changing.card.channel.title}` : focused ? facts(focused.name, focused.more, focused.when) : '';
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <View style={styles.top}>
          <Text style={type.large}>Channels</Text>
          {/* What lies below reaches further to the right, and Right would lead there. */}
          <TVFocusGuideView trapFocusRight style={styles.find}>
            <View style={styles.box}><Field bare handle={field} label="Find a channel" value={text} example="Find a channel, or what is on it" change={setText} onFocus={above} /></View>
            {text !== '' && <Button label="Show all" onFocus={above} onPress={() => setText('')} />}
            <Button icon="plus" label="New channel" hint="Makes one from rules, such as its genres" onFocus={above} onPress={make} />
          </TVFocusGuideView>
        </View>
        <Text style={[type.body, { color: color.text }]} numberOfLines={1}>{line || ' '}</Text>
        <Text style={type.small} numberOfLines={1}>{problem || (found ? fits
          : 'Times count from now. A channel waits for you, and moves on only when you watch it.')}</Text>
      </View>
      {found && !rows.length ? <Message>{`No channel fits “${found.text}”. Try another name, a genre, or a title that could be on one.`}</Message> : (
        <FlatList
          ref={list} data={rows} keyExtractor={(r) => r.card.channel.id} style={styles.rows} contentContainerStyle={styles.end} showsVerticalScrollIndicator={false} scrollEnabled={false}
          initialNumToRender={4} windowSize={5} getItemLayout={(_, index) => ({ length: ROW, offset: ROW * index, index })} extraData={[pages, now]}
          renderItem={({ item: { card, fit }, index }) => {
            const { id } = card.channel;
            return (
              <GuideRow card={card} fit={fit} page={pages.get(id)} now={now} first={index === 0 && at === undefined} press={press}
                change={card.automatic || card.locked ? undefined : () => {
                  [wanted.current, was.current] = [id, index];
                  go({ name: 'channel', id });
                }}
                onFocus={(place) => {
                  here.current = id;
                  setStanding({ id, place });
                  if (wanted.current === undefined || wanted.current === id) list.current?.scrollToOffset({ offset: offsetOf(index, rows.length), animated: true });
                }}
                hold={(h) => void (h ? handles.set(id, h) : handles.delete(id))} />
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 10, gap: 6 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 40 },
  find: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  box: { width: 300 },
  rows: { position: 'absolute', left: PAGE - ROOM, right: 0, top: TOP, height: screen.height - TOP },
  end: { paddingBottom: screen.height },
  name: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 26, paddingLeft: ROOM, paddingRight: safe.x },
  shrinks: { flexShrink: 1 },
  cells: { flexDirection: 'row', gap: GAP, padding: ROOM, height: CELL.height + 2 * ROOM },
  cell: { ...CELL, borderRadius: 8, backgroundColor: color.surface, paddingHorizontal: 12, paddingVertical: 9, gap: 3 },
  on: { backgroundColor: color.raised },
  whole: { width: screen.width - PAGE - safe.x, justifyContent: 'center' },
  last: { width: CELL.width - CHANGE - GAP },
  less: { width: screen.width - PAGE - safe.x - CHANGE - GAP },
  change: { width: CHANGE, paddingHorizontal: 0, alignItems: 'center', justifyContent: 'center', marginLeft: 'auto', marginRight: safe.x - ROOM },
  foot: { marginTop: 'auto', gap: 5 },
});
