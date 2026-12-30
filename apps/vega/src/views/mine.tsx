import { useMemo, useSyncExternalStore } from 'react';
import { Text } from 'react-native';
import { Button, useDesk } from './parts.tsx';
import { Rows } from './rows.tsx';
import { type } from './theme.ts';

/** What the viewer saved, queued and collected. The page of a title has the buttons that take it off again. */
export function Mine({ shown }: { shown: boolean }) {
  const { viewer, go } = useDesk();
  const rows = useSyncExternalStore(viewer.subscribe, viewer.mine);
  const nothing = rows.every((r) => 'empty' in r);
  // Something has to have the focus on a page without cards.
  const head = useMemo(() => (nothing ? { height: 62, draw: (atHead: () => void) => <Button first primary icon="search" label="Search your library" onPress={() => go({ name: 'search' })} onFocus={atHead} /> } : undefined), [nothing, go]);
  return <Rows key={String(nothing)} rows={rows} shown={shown} head={head} blank={<Text style={type.hero}>My list</Text>} />;
}
