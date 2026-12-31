/** Tells by ear that the microphone is open, and that it is closed again. Made here, so there is no file to load. */
const KEY = 'microphone-sounds';
export const soundsOn = (): boolean => localStorage.getItem(KEY) !== 'off';
export const setSounds = (on: boolean): void => (on ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, 'off'));

/** Up when it opens, and down when it closes. In hertz. */
const TONES = { open: [587, 880], closed: [880, 587] } as const;
const [SECONDS, LOUDNESS] = [0.12, 0.06];
/** What the room and the loudspeakers still hold after the last of it. */
const FADES_MS = 60;
/** A machine without a loudspeaker never gets to the end of a sound. */
const GIVE_UP_MS = 700;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Resolves once it cannot be heard any more. It never fails: speaking works without it. */
export async function play(what: keyof typeof TONES): Promise<void> {
  if (!soundsOn()) return;
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    const [tone, volume] = [context.createOscillator(), context.createGain()];
    const from = context.currentTime;
    const [first, second] = TONES[what];
    tone.frequency.setValueAtTime(first, from);
    tone.frequency.setValueAtTime(second, from + SECONDS / 2);
    // Without a slope at both ends it clicks.
    volume.gain.setValueAtTime(0, from);
    volume.gain.linearRampToValueAtTime(LOUDNESS, from + 0.015);
    volume.gain.setValueAtTime(LOUDNESS, from + SECONDS - 0.04);
    volume.gain.linearRampToValueAtTime(0, from + SECONDS);
    tone.connect(volume).connect(context.destination);
    const over = new Promise<void>((done) => tone.addEventListener('ended', () => done(), { once: true }));
    tone.start(from);
    tone.stop(from + SECONDS);
    await Promise.race([over, wait(GIVE_UP_MS)]);
    await wait(context.outputLatency * 1000 + FADES_MS);
  } catch {
    // There is nothing to play it on.
  } finally {
    void context?.close().catch(() => {});
  }
}
