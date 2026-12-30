import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TVFocusGuideView } from '@amazon-devices/react-native-kepler';
import { episodeCode, facts, type Card } from '@jellymind/app-logic';
import { explain } from '../logic/problems.ts';
import { standing } from '../logic/spoken.ts';
import { Icon } from './icons.tsx';
import { Backdrop, Button, Message, useDesk } from './parts.tsx';
import { Focusable } from './remote.tsx';
import { color, PAGE, safe, type } from './theme.ts';

const STARS = [1, 2, 3, 4, 5];
const starsOf = (n: number) => `${n} ${n === 1 ? 'star' : 'stars'}`;

/** The viewer's own rating. It starts at the one given, or in the middle, so that any is two presses away. */
function Rating({ card, named }: { card: Card; /** For a page that is about something else. */ named: boolean }) {
  const { viewer, attempt } = useDesk();
  const mine = card.mine ?? 0;
  const [begins] = useState(mine || 3);
  return (
    <View style={styles.part}>
      <Text style={type.medium}>{named ? `Your rating of ${card.title}` : 'Your rating'}</Text>
      <TVFocusGuideView autoFocus style={styles.stars}>
        {STARS.map((n) => (
          <Focusable
            key={n} first={n === begins} label={n === mine ? `${starsOf(n)}, your rating` : starsOf(n)} chosen={n === mine} style={styles.star}
            hint={n === mine ? 'Takes your rating away' : `Rates ${card.title}`}
            onPress={() => attempt(() => viewer.setRating(card.id, n === mine ? undefined : n), n === mine ? `Your rating of ${card.title} is taken away` : `You gave ${card.title} ${starsOf(n)}`)}
          >
            <Icon name="star" size={26} color={n <= mine ? color.primary : color.soft} fill={n <= mine} />
          </Focusable>
        ))}
      </TVFocusGuideView>
      <Text style={type.small}>{mine ? 'Select the same star again to take it away.' : 'It shapes what is suggested to you. Only you see it.'}</Text>
    </View>
  );
}

/**
 * What one seldom needs of a title, away from its page so that Play and the lists have room there. For an episode the
 * rating and the suggestions are those of its show, as only whole shows are suggested.
 */
export function More({ id }: { id: string }) {
  const { viewer, go, say, attempt } = useDesk();
  const home = useSyncExternalStore(viewer.subscribe, viewer.home);
  const card = useMemo(() => viewer.card(id), [viewer, id, home]);
  /** Where in Watch later it was before it was marked here. */
  const spot = useRef(-1);
  if (!card) return <Message>This title is not in your library any more.</Message>;
  const episode = card.type === 'Episode';
  const whole = episode ? viewer.card(card.seriesId ?? '') : card;
  const state = episode ? facts(card.played && 'Watched', whole?.hidden && 'The show is not suggested to you') : standing(card);
  const watched = async () => {
    spot.current = await viewer.setPlayed(id, !card.played, spot.current);
  };
  return (
    <View style={StyleSheet.absoluteFill}>
      <Backdrop art={card.wide} />
      <View style={styles.page}>
        <View style={styles.name}>
          <Text style={type.large} numberOfLines={2}>{episode ? facts(card.seriesTitle, episodeCode(card), card.title) : card.title}</Text>
          <Text style={[type.body, { color: color.primary }]} numberOfLines={1}>{state || ' '}</Text>
        </View>
        {whole && <Rating card={whole} named={episode} />}
        <TVFocusGuideView autoFocus style={styles.actions}>
          <Button first={!whole} icon="check" on={card.played} label={card.played ? 'Mark as not watched' : 'Mark as watched'} hint={card.type === 'Series' ? 'All its episodes' : undefined}
            onPress={() => attempt(watched, `${card.title} marked as ${card.played ? 'not watched' : 'watched'}`)} />
          {whole && <Button icon="hide" on={!!whole.hidden} label={whole.hidden ? 'Suggest again' : episode ? 'Not interested in this show' : 'Not interested'} hint={whole.hidden ? undefined : `${whole.title} is not suggested to you any more`}
            onPress={() => attempt(() => viewer.setHidden(whole.id, !whole.hidden), whole.hidden ? `${whole.title} may be suggested again` : `${whole.title} will not be suggested`)} />}
          {whole && !episode && <Button icon="channels" label="Start a channel from this" hint="It fills itself with titles like this one"
            onPress={() => void viewer.startChannel(whole).then((channel) => go({ name: 'channels', id: channel }), (e: unknown) => say(explain(e)))} />}
        </TVFocusGuideView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { position: 'absolute', left: PAGE, right: safe.x, top: 0, bottom: 0, justifyContent: 'center', gap: 34 },
  name: { gap: 6, width: 560 },
  part: { gap: 10 },
  stars: { flexDirection: 'row', gap: 14 },
  star: { width: 46, height: 46, borderRadius: 8, backgroundColor: color.overlay, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', gap: 14 },
});
