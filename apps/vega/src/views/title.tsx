import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { episodeCode, facts, left, progress, runtime, type Card, type Row } from '@jellymind/app-logic';
import type { Details } from '@jellymind/viewer';
import { explain } from '../logic/problems.ts';
import { lineOf, playLabel, showOf } from '../logic/title.ts';
import { Backdrop, Button, Heading, Keep, Message, POSTER, Progress, useDesk, WIDE, WideCard } from './parts.tsx';
import { Focusable } from './remote.tsx';
import { Shelf, SHELF, Track } from './shelf.tsx';
import { color, PAGE, ROOM, safe, screen, type } from './theme.ts';

/** How far down the page each part is moved when the focus is in it. */
const SEASONS = 24 + 44;
const EPISODES = SEASONS + POSTER.height + 2 * ROOM + 52;

function Episodes({ card, episodes, onFocus }: { card: Card; episodes: readonly Card[]; onFocus(): void }) {
  const { viewer, play } = useDesk();
  const show = useMemo(() => showOf(episodes, viewer.nextOf(card.id)), [episodes, viewer, card.id]);
  const [chosen, setChosen] = useState<number>();
  const [focused, setFocused] = useState<Card>();
  const season = show.seasons.find((s) => s.number === chosen) ?? show.seasons[show.at];
  if (!season) return null;
  const about = season.episodes.find((e) => e.id === focused?.id) ?? season.episodes.find((e) => e.id === show.next?.id) ?? season.episodes[0];
  return (
    <View style={{ height: EPISODES }}>
      <Heading title="Episodes" reason={`${season.watched} of ${season.episodes.length} watched`} />
      <View style={styles.seasons}>
        {show.seasons.map((s) => (
          <Focusable key={s.number} label={s.name} radius={18} onPress={() => setChosen(s.number)} onFocus={onFocus} style={[styles.season, s === season && styles.chosen]}>
            <Text style={[type.title, s === season && { color: color.background }]}>{s.name}</Text>
          </Focusable>
        ))}
      </View>
      <Track key={season.number} items={season.episodes} width={WIDE.width} height={POSTER.height} keyOf={(e) => e.id}
        onFocus={(e) => {
          setFocused(e);
          onFocus();
        }}
        draw={(e, _, focus) => (
          <WideCard card={e} title={`${e.episode ?? ''}  ${e.title}`.trim()} line={e.position ? `${runtime(left(e))} left` : e.id === show.next?.id && !e.played ? `Up next · ${runtime(e.duration)}` : runtime(e.duration)}
            onPress={() => play(e.id)} onFocus={focus} />
        )} />
      <Text style={[type.body, styles.aboutEpisode]} numberOfLines={2}>{about?.overview}</Text>
    </View>
  );
}

export function Title({ id }: { id: string }) {
  const { viewer, play, go, say } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const [details, setDetails] = useState<Details>();
  const [alike, setAlike] = useState<Row>();
  const [problem, setProblem] = useState('');
  const page = useRef<ScrollView>(null);
  useEffect(() => {
    let current = true;
    viewer.details(id).then((d) => {
      if (current) setDetails(d);
      return viewer.alike(d.card);
    }).then((row) => current && setAlike(row), (e: unknown) => current && setProblem(explain(e)));
    return () => {
      current = false;
    };
  }, [id, viewer]);
  // What is known shows at once, and a change made here shows as soon as it is made.
  const card = useMemo(() => viewer.card(id) ?? details?.card, [id, viewer, details, home]);
  if (!card) return <Message>{problem || 'Loading…'}</Message>;
  /** One that is in the queue by itself. Everywhere else its show is opened. */
  const episode = card.type === 'Episode';
  const episodes = episode ? [] : (details?.episodes ?? []).map((e) => viewer.card(e.id) ?? e);
  const next = card.type === 'Series' ? showOf(episodes, viewer.nextOf(id)).next : undefined;
  const to = (y: number) => page.current?.scrollTo({ y, animated: true });
  const people = (role: string) => details?.people.filter((p) => p.role === role).map((p) => p.name).slice(0, 3).join(', ');
  const cast = details?.people.filter((p) => !['Director', 'Writer', 'Creator', 'Producer'].includes(p.role)).slice(0, 4).map((p) => p.name).join(', ');
  const crew = [['Director', people('Director')], ['With', cast]].filter(([, v]) => v);
  return (
    <ScrollView ref={page} style={StyleSheet.absoluteFill} contentContainerStyle={styles.page} showsVerticalScrollIndicator={false} scrollEnabled={false}>
      <Backdrop art={card.wide} />
      <View style={styles.head}>
        <Text style={type.hero} numberOfLines={2}>{episode ? card.seriesTitle ?? card.title : card.title}</Text>
        {episode && <Text style={type.large} numberOfLines={2}>{facts(episodeCode(card), card.seriesTitle && card.title)}</Text>}
        <Text style={type.title} numberOfLines={1}>{lineOf(card, details)}</Text>
        {card.genres.length > 0 && <Text style={type.small} numberOfLines={1}>{card.genres.slice(0, 5).join(', ')}</Text>}
        <Text style={[type.body, styles.overview]} numberOfLines={5}>{card.overview}</Text>
        {crew.map(([k, v]) => <Text key={k} style={type.small} numberOfLines={1}><Text style={{ color: color.muted }}>{k}  </Text>{v}</Text>)}
        {card.position > 0 && <View style={styles.resume}><Progress value={progress(card)} style={styles.progress} /><Text style={type.small}>{`${runtime(left(card))} left`}</Text></View>}
        {problem !== '' && <Text style={[type.small, { color: color.warning }]}>{problem}</Text>}
      </View>
      <View style={styles.actions}>
        <Button first primary icon="play" label={playLabel(card, next)} onPress={() => play(next?.id ?? id)} onFocus={() => to(0)} />
        {card.type !== 'Series' && card.position > 0 && <Button icon="restart" label="Start over" onPress={() => play(id, true)} onFocus={() => to(0)} />}
        <Keep card={card} onFocus={() => to(0)} />
        {episode ? card.seriesId && <Button icon="info" label="All episodes" onPress={() => go({ name: 'title', id: card.seriesId ?? id })} onFocus={() => to(0)} />
          : <Button icon="channels" label="Start a channel from this" onPress={() => void viewer.startChannel(card).then((channel) => go({ name: 'channels', id: channel }), (e: unknown) => say(explain(e)))} onFocus={() => to(0)} />}
      </View>
      {episodes.length > 0 && <Episodes card={card} episodes={episodes} onFocus={() => to(HEAD - 22)} />}
      {alike && alike.cards.length > 0 && <Shelf row={alike} onFocus={() => to(episodes.length ? HEAD + SEASONS : HEAD - (screen.height - SHELF - safe.y))} />}
    </ScrollView>
  );
}

const HEAD = 392;
const styles = StyleSheet.create({
  page: { paddingLeft: PAGE - ROOM, paddingBottom: 120 },
  head: { height: HEAD - 84, paddingLeft: ROOM, paddingTop: safe.y + 14, width: 500, justifyContent: 'flex-end', gap: 7 },
  overview: { marginTop: 2 },
  resume: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  progress: { width: 220 },
  actions: { height: 84, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: ROOM },
  seasons: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: ROOM },
  season: { height: 30, borderRadius: 15, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: color.raised },
  chosen: { backgroundColor: color.text },
  aboutEpisode: { paddingLeft: ROOM, width: 700, height: 52 },
});
