import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { facts, searchIdeas, type Card } from '@jellymind/app-logic';
import { Search } from '../logic/search.ts';
import { about } from '../logic/title.ts';
import { Field } from './field.tsx';
import { Grid, type Section } from './grid.tsx';
import { Button, useDesk } from './parts.tsx';
import { color, PAGE, safe, type } from './theme.ts';

const TOP = 172;

export function SearchPage() {
  const { viewer, go, open, play } = useDesk();
  const search = useMemo(() => new Search(viewer.seeker), [viewer]);
  // What is still being looked for when the viewer leaves is of no use to anybody.
  useEffect(() => () => search.close(), [search]);
  const s = useSyncExternalStore(search.subscribe, search.state);
  // A title that is saved or watched on the way shows that when the viewer comes back.
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const [typed, setTyped] = useState('');
  const [focused, setFocused] = useState<{ card: Card; why?: string | undefined }>();
  const ideas = useMemo(() => searchIdeas(viewer.titles()), [viewer, home]);
  const sections = useMemo((): Section[] => {
    const now = (all: typeof s.titles) => all.map((m) => ({ ...m, card: viewer.card(m.card.id) ?? m.card }));
    return [{ named: true, items: now(s.titles) }, { title: 'Episodes', wide: true, items: now(s.episodes) }];
  }, [s.titles, s.episodes, viewer, home]);
  const field = useRef<{ focus(): void }>(null);
  const use = (text: string) => {
    // The button that was pressed goes away, and the focus with it.
    field.current?.focus();
    setTyped(text);
    search.look(text, true);
  };
  const { start } = s;
  const none = s.phase === 'done' && !s.titles.length && !s.episodes.length;
  const title = s.command ? 'Nothing is playing' : none ? `Nothing found for “${s.text}”` : `Results for “${s.text}”`;
  const line = focused && facts(about(focused.card).title, about(focused.card).line, focused.why);
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        <View style={styles.box}>
          <Field first bare handle={field} label="Search" value={typed} example="A title, a person, or what it is about" onFocus={() => setFocused(undefined)}
            change={(text) => {
              setTyped(text);
              search.look(text);
            }} done={() => search.look(search.state().text, true)} />
        </View>
        {s.phase !== 'idle' && (
          <>
            <Text style={[type.medium, styles.title]} numberOfLines={1}>{title}</Text>
            <Text style={type.small} numberOfLines={1}>{s.command ? 'That works while something plays, with the keys of the remote.' : s.thinking ? 'Reading your request…' : s.how}</Text>
            <Text style={[type.small, { color: color.text }]} numberOfLines={1}>{line ?? ' '}</Text>
          </>
        )}
      </View>
      {start && (
        <View style={styles.start}>
          {'card' in start ? <Button primary icon="play" label={`Play ${start.card.title}`} onPress={() => (start.card.type === 'Series' ? open(start.card) : play(start.card.id))} />
            : <Button primary label={`Open ${start.title}`} onPress={() => go({ name: 'list', id: start.list })} />}
        </View>
      )}
      {(s.phase === 'idle' || none) && !start ? (
        <View style={[styles.ideas, none && styles.lower]}>
          {none && !s.command && <Text style={type.body}>Try fewer words, a genre, or part of a title. For example:</Text>}
          <Text style={type.medium}>Genres</Text>
          <View style={styles.wrap}>{ideas.genres.map((g) => <Button key={g} label={g} onPress={() => use(g)} />)}</View>
          <Text style={[type.medium, styles.next]}>In your own words</Text>
          <View style={styles.wrap}>{ideas.examples.map((e) => <Button key={e} label={e} onPress={() => use(e)} />)}</View>
        </View>
      ) : <Grid sections={sections} top={start ? TOP + 48 : TOP} onFocus={(card, why) => setFocused({ card, why })} />}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 5 },
  box: { width: 520 },
  title: { marginTop: 9 },
  start: { position: 'absolute', left: PAGE, top: TOP, flexDirection: 'row' },
  ideas: { position: 'absolute', left: PAGE, right: safe.x, top: 108, gap: 14 },
  lower: { top: TOP },
  next: { marginTop: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
});
