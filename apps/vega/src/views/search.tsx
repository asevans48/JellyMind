import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { facts, searchIdeas, type Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { MANY, Search } from '../logic/search.ts';
import { about } from '../logic/title.ts';
import { mayStart } from '../logic/viewer.ts';
import { Field } from './field.tsx';
import { Grid, type Section } from './grid.tsx';
import { Button, titlesOf, useDesk } from './parts.tsx';
import { useAnnounced } from './speaker.tsx';
import { color, PAGE, safe, type } from './theme.ts';
import { heightOf, Understood } from './understood.tsx';

const TOP = 172;
export function SearchPage() {
  const { viewer, go, open, play, say } = useDesk();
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
  const [making, setMaking] = useState(false);
  const found = s.titles.map((m) => m.card);
  const make = () => {
    if (making) return;
    setMaking(true);
    viewer.channelFrom(s.text, found).then((id) => go({ name: 'channels', id }), (e: unknown) => say(explain(e))).finally(() => setMaking(false));
  };
  const none = s.phase === 'done' && !s.titles.length && !s.episodes.length;
  const title = s.command ? 'Nothing is playing' : none ? `Nothing found for “${s.text}”` : `Results for “${s.text}”`;
  const { chips } = s;
  const top = TOP + heightOf(chips);
  const [words, setWords] = useState('');
  const how = s.command ? 'That works while something plays, with the keys of the remote.' : s.thinking ? 'Reading your request…' : s.how;
  const count = s.titles.length + s.episodes.length;
  useAnnounced(s.phase === 'done' && !s.thinking ? `${none || s.command ? title : `${titlesOf(count)} found for “${s.text}”`}. ${how}` : undefined);
  const line = focused && facts(about(focused.card).title, about(focused.card).line, focused.why);
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.head}>
        {/* What lies below reaches further to the right, and Right would lead there. */}
        <TVFocusGuideView trapFocusRight style={styles.top}>
          <View style={styles.box}>
            <Field first bare handle={field} label="Search" about="A title, a person, or what it is about" value={typed} example="A title, a person, or what it is about" onFocus={() => setFocused(undefined)}
              change={(text) => {
                setTyped(text);
                search.look(text);
              }} done={() => search.look(search.state().text, true)} />
          </View>
          {s.phase === 'done' && !s.command && found.some(mayStart) && (
            <Button icon="channels" label="Make a channel from this" hint="It starts from what was found, and fills itself with titles like it" onFocus={() => setFocused(undefined)} onPress={make} />
          )}
          {s.phase === 'done' && !s.command && !start && s.titles.length > MANY && search.narrows && (
            <View style={styles.narrow}>
              <Field bare label="Narrow these down" about="Such as: only unwatched, under 2 hours" value={words} example="Narrow these down" change={setWords} onFocus={() => setFocused(undefined)} done={() => {
                // With few titles left there is nothing to narrow, and this goes away.
                field.current?.focus();
                setWords('');
                search.narrow(words);
              }} />
            </View>
          )}
        </TVFocusGuideView>
        {s.phase !== 'idle' && (
          <>
            <Text style={[type.medium, styles.title]} numberOfLines={1}>{title}</Text>
            <Text style={type.small} numberOfLines={1}>{how}</Text>
            <Text style={[type.small, { color: color.text }]} numberOfLines={1}>{line ?? ' '}</Text>
          </>
        )}
      </View>
      {chips.length > 0 && (
        <Understood chips={chips} top={TOP} onFocus={() => setFocused(undefined)} take={(plan) => {
          field.current?.focus();
          search.without(plan);
        }} />
      )}
      {start && (
        <View style={[styles.start, { top }]}>
          {'card' in start ? <Button primary icon="play" label={`Play ${start.card.title}`} onPress={() => (start.card.type === 'Series' ? open(start.card) : play(start.card.id))} />
            : <Button primary label={`Open ${start.title}`} onPress={() => go({ name: 'list', id: start.list })} />}
        </View>
      )}
      {(s.phase === 'idle' || none) && !start ? (
        <View style={[styles.ideas, none && { top }]}>
          {none && !s.command && <Text style={type.body}>{chips.length ? 'Take away one of these to find more, or try something else:' : 'Try fewer words, a genre, or part of a title. For example:'}</Text>}
          <Text style={type.medium}>Genres</Text>
          <View style={styles.wrap}>{ideas.genres.map((g) => <Button key={g} label={g} onPress={() => use(g)} />)}</View>
          <Text style={[type.medium, styles.next]}>In your own words</Text>
          <View style={styles.wrap}>{ideas.examples.map((e) => <Button key={e} label={e} onPress={() => use(e)} />)}</View>
        </View>
      ) : <Grid sections={sections} top={start ? top + 48 : top} onFocus={(card, why) => setFocused({ card, why })} />}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', left: PAGE, right: safe.x, top: safe.y + 14, gap: 5 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  box: { flex: 1 },
  narrow: { width: 190 },
  title: { marginTop: 9 },
  start: { position: 'absolute', left: PAGE, right: safe.x, top: TOP, flexDirection: 'row' },
  ideas: { position: 'absolute', left: PAGE, right: safe.x, top: 108, gap: 14 },
  next: { marginTop: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
});
