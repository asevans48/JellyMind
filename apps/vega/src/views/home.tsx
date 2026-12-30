import { useMemo, useSyncExternalStore, type Ref } from 'react';
import { sentences } from '../logic/spoken.ts';
import { about, playLabel } from '../logic/title.ts';
import { Button, Keep, Message, useDesk } from './parts.tsx';
import { Rows, type RowsHandle } from './rows.tsx';

const ACTIONS = 62;

export function Home({ handle, shown }: { handle: Ref<RowsHandle>; shown: boolean }) {
  const { viewer, open, play } = useDesk();
  const { hero, heroWhy, rows } = useSyncExternalStore(viewer.subscribe, viewer.home);
  const head = useMemo(() => hero && {
    height: ACTIONS,
    draw: (atHead: () => void) => (
      <>
        <Button first primary icon="play" label={playLabel(hero)} spoken={`${playLabel(hero)} ${hero.title}`} about={sentences(heroWhy, about(hero).line, hero.overview)} onPress={() => play(hero.id)} onFocus={atHead} />
        <Button icon="info" label="Details" hint="Opens its page" onPress={() => open(hero)} onFocus={atHead} />
        <Keep card={hero} onFocus={atHead} />
      </>
    ),
  }, [hero, heroWhy, open, play]);
  if (!rows.length && !hero) return <Message>There are no movies or shows in this library yet.</Message>;
  return <Rows rows={rows} shown={shown} handle={handle} hero={hero} heroWhy={heroWhy} head={head} />;
}
