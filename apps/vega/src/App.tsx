import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, BackHandler, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@amazon-devices/react-native-async-storage__async-storage';
import { version } from '../package.json';
import { Keep } from './logic/keep.ts';
import { explain } from './logic/problems.ts';
import type { OnAir } from './logic/film.ts';
import type { Player } from './logic/player.ts';
import { Session } from './logic/session.ts';
import { pageOf } from './logic/title.ts';
import type { Viewer } from './logic/viewer.ts';
import { Account } from './views/account.tsx';
import { Channel } from './views/channel.tsx';
import { Away, Connect, SignIn } from './views/connect.tsx';
import { Guide } from './views/channels.tsx';
import { EditChannel } from './views/edit-channel.tsx';
import { Forget, History } from './views/history.tsx';
import { Home } from './views/home.tsx';
import { ListPage, RowPage } from './views/list.tsx';
import { Menu, type Place } from './views/menu.tsx';
import { Mine } from './views/mine.tsx';
import { PlayerScreen } from './views/player.tsx';
import { DeskContext, Message, type Desk, type Page } from './views/parts.tsx';
import { Screen } from './views/remote.tsx';
import type { RowsHandle } from './views/rows.tsx';
import { More } from './views/more.tsx';
import { SearchPage } from './views/search.tsx';
import { color, safe, type } from './views/theme.ts';
import { announce, Speaker } from './views/speaker.tsx';
import { Title } from './views/title.tsx';

const session = new Session({ keep: new Keep(AsyncStorage), version });
const TOAST_MS = 4000;

export function App() {
  const state = useSyncExternalStore(session.subscribe, session.state);
  useEffect(() => void session.start(), []);
  return (
    <View style={styles.app}>
      {state.phase === 'starting' || state.phase === 'loading' ? <Message>{state.phase === 'loading' ? `Opening ${state.name}…` : ''}</Message>
        : state.phase === 'connect' ? <Connect session={session} state={state} />
        : state.phase === 'sign-in' ? <SignIn session={session} state={state} />
        : state.phase === 'away' ? <Away session={session} state={state} />
        : <Pages viewer={state.viewer} />}
      <Speaker />
      {state.phase === 'sign-in' && <BackTo go={() => session.otherServer()} />}
    </View>
  );
}
/** What Back does, while this is there. */
function BackTo({ go }: { go(): void }) {
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      go();
      return true;
    });
    return () => back.remove();
  }, [go]);
  return null;
}

const PLACES: readonly string[] = ['search', 'channels', 'mine', 'account'] satisfies Place[];
/** The place in the menu that a page belongs to: the last one on the way to it. */
const placeOf = (pages: readonly Page[]) => (pages.toReversed().find((p) => PLACES.includes(p.name))?.name ?? 'home') as Place;

/** The pages of someone who is signed in. Those behind the one that is shown stay as they are, for the way back. */
function Pages({ viewer }: { viewer: Viewer }) {
  const [pages, setPages] = useState<Page[]>([]);
  const [playing, setPlaying] = useState<{ id: string; fromStart: boolean; on?: OnAir | undefined }>();
  const player = useRef<Player>(undefined);
  const [toast, setToast] = useState('');
  const home = useRef<RowsHandle>(null);
  useEffect(() => {
    if (!toast) return undefined;
    announce(toast);
    const timer = setTimeout(() => setToast(''), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (playing) {
        if (player.current?.back() !== false) void player.current?.close();
      } else if (pages.length) setPages(pages.slice(0, -1));
      // From further down Home the first press goes to its top, and the next one leaves.
      else if (!home.current?.toTop()) BackHandler.exitApp();
      return true;
    });
    return () => back.remove();
  }, [pages, playing]);
  useEffect(() => {
    const shown = AppState.addEventListener('change', (now) => {
      if (now === 'active') void viewer.back().catch(() => {});
      // Nobody is watching any more, and Jellyfin should not go on converting.
      else if (now === 'background') void player.current?.close();
    });
    return () => shown.remove();
  }, [viewer]);
  useEffect(() => {
    viewer.tell = setToast;
  }, [viewer]);
  const go = useCallback((page: Page) => setPages((all) => [...all, page]), []);
  const leave = useCallback(() => setPages((all) => all.slice(0, -1)), []);
  const desk = useMemo((): Desk => ({
    viewer, go, leave, turnTo: (page) => setPages([page]), play: (id, fromStart = false, on = undefined) => setPlaying({ id, fromStart, on }), open: (card) => go({ name: 'title', id: pageOf(card) }), say: setToast,
    attempt: (work, done) => void work().then(() => setToast(done), (e: unknown) => setToast(explain(e))),
  }), [viewer, go, leave]);
  const top = pages.at(-1);
  const at = placeOf(pages);
  const draw = (p: Page, shown: boolean) => {
    switch (p.name) {
      case 'title': return <Title id={p.id} shown={shown} />;
      case 'more': return <More id={p.id} />;
      case 'list': return <ListPage id={p.id} />;
      case 'row': return <RowPage id={p.id} />;
      case 'channels': return <Guide at={p.id} shown={shown} />;
      case 'channel': return <Channel id={p.id} shown={shown} />;
      case 'edit-channel': return <EditChannel id={p.id} />;
      case 'history': return <History shown={shown} />;
      case 'forget': return <Forget id={p.id} />;
      case 'search': return <SearchPage />;
      case 'mine': return <Mine shown={shown} />;
      case 'account': return <Account signOut={() => session.signOut()} />;
    }
  };
  return (
    <DeskContext.Provider value={desk}>
      <Screen shown={!top && !playing}><Home handle={home} shown={!top && !playing} /></Screen>
      {pages.map((p, i) => (
        <Screen key={`${i} ${p.name} ${'id' in p ? p.id : ''}`} shown={p === top && !playing}>
          {draw(p, p === top && !playing)}
        </Screen>
      ))}
      {/* A new one for each place, or Left would lead to where the viewer was in it last. */}
      {!playing && <Menu key={at} at={at} go={(place) => {
        if (place === 'home' && !top) home.current?.start();
        setPages(place === 'home' ? [] : [{ name: place }]);
      }} />}
      {playing && <PlayerScreen {...playing} handle={player} closed={() => setPlaying(undefined)} />}
      {toast !== '' && <View pointerEvents="none" style={styles.toast}><Text style={type.title}>{toast}</Text></View>}
    </DeskContext.Provider>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: color.background },
  toast: { position: 'absolute', bottom: safe.y + 8, alignSelf: 'center', paddingHorizontal: 18, paddingVertical: 11, borderRadius: 12, backgroundColor: color.overlay, borderWidth: 1, borderColor: color.outline },
});
