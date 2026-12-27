import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {useTVEventHandler} from '@amazon-devices/react-native-kepler';
import {KeplerVideoSurfaceView, VideoPlayer} from '@amazon-devices/react-native-w3cmedia';
import {HOST} from './host';

const CLIPS = ['h264-aac.mp4', 'live.mp4', 'h264-aac.mkv', 'h264-aac-front.mkv', 'h264-ac3.mkv', 'h264-ac3.mp4', 'hevc-aac.mp4', 'mpeg2-ac3.mkv', 'hls.m3u8'];
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const report = (line: string) => fetch(`${HOST}/report`, {method: 'POST', body: line}).catch(() => {});

/** Plays a clip for a few seconds, jumps ahead, and says what happened. */
async function attempt(clip: string, surface: string): Promise<string> {
  const player = new VideoPlayer();
  const seen: string[] = [];
  const began = Date.now();
  let first = 0;
  try {
    await player.initialize();
    for (const name of ['loadedmetadata', 'playing', 'error', 'ended', 'seeked']) {
      player.addEventListener(name, () => {
        seen.push(name);
        if (name === 'playing' && !first) first = Date.now() - began;
      });
    }
    player.setSurfaceHandle(surface);
    player.autoplay = true;
    player.src = `${HOST}/${clip}`;
    await wait(6000);
    const at = player.currentTime;
    const {videoWidth, videoHeight, duration} = player;
    let jump = '';
    if (at > 1 && clip !== 'live.mp4') {
      player.currentTime = 40;
      await wait(3500);
      const soon = player.currentTime;
      await wait(4000);
      jump = `, after a jump to 40: ${soon.toFixed(1)} then ${player.currentTime.toFixed(1)}`;
    }
    const verdict = at > 1 ? 'PLAYS' : 'FAILS';
    return `${verdict} ${clip}: ${at.toFixed(1)} s in, first picture ${first} ms, ${videoWidth}x${videoHeight}, length ${duration}${jump}, events ${seen.join(' ')}${player.error ? `, error ${player.error.code} ${player.error.message}` : ''}`;
  } catch (e) {
    return `FAILS ${clip}: ${String(e)} (${seen.join(' ')})`;
  } finally {
    try {
      player.pause();
      player.clearSurfaceHandle(surface);
      await player.deinitialize();
    } catch {}
  }
}

export const App = () => {
  const [lines, setLines] = useState<string[]>(['Starting']);
  const started = useRef(false);
  const say = useCallback((line: string) => {
    setLines((l) => [...l.slice(-9), line]);
    void report(line);
  }, []);
  useTVEventHandler((e: {eventType: string; eventKeyAction?: number}) => say(`KEY ${e.eventType} ${e.eventKeyAction ?? ''}`));
  useEffect(() => {
    fetch(`${HOST}/jf/System/Info/Public`).then(async (r) => say(`SERVER ${((await r.json()) as {ServerName: string}).ServerName}`), (e: unknown) => say(`SERVER failed ${String(e)}`));
    say(`HAS ${['TextDecoder', 'AbortController', 'URL', 'URLSearchParams', 'WebSocket', 'structuredClone', 'Intl'].filter((n) => n in globalThis).join(' ')}; toSorted ${'toSorted' in Array.prototype}; groupBy ${'groupBy' in Map}`);
  }, [say]);
  const ready = async (surface: string) => {
    if (started.current) return;
    started.current = true;
    for (const clip of CLIPS) say(await attempt(clip, surface));
    say('DONE');
  };
  return (
    <View style={styles.page}>
      <KeplerVideoSurfaceView style={styles.video} onSurfaceViewCreated={(h: string) => void ready(h)} />
      <View style={styles.text}>
        {lines.map((l, i) => <Text key={i} style={styles.line} numberOfLines={2}>{l}</Text>)}
        <View style={styles.row}>
          {['One', 'Two', 'Three'].map((n, i) => (
            <Pressable key={n} hasTVPreferredFocus={i === 0} onFocus={() => say(`FOCUS ${n}`)} onPress={() => say(`PRESS ${n}`)} style={({focused}: any) => [styles.button, focused && styles.on]}>
              <Text style={styles.line}>{n}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  page: {flex: 1, backgroundColor: '#0a0c10', flexDirection: 'row', padding: 40, gap: 30},
  video: {width: 960, height: 540},
  text: {flex: 1, gap: 8},
  line: {color: '#fff', fontSize: 20},
  row: {flexDirection: 'row', gap: 16},
  button: {padding: 16, borderWidth: 3, borderColor: '#333'},
  on: {borderColor: '#74e0c8'},
});
