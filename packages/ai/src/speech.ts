/** Turns speech into text. Audio is mono, 16,000 samples a second, from -1 to 1. */
export interface Recogniser {
  readonly name: string;
  transcribe(audio: Float32Array, signal?: AbortSignal): Promise<string>;
}
export const SAMPLE_RATE = 16_000;
/** Longer than any request for something to watch. */
export const LONGEST_SECONDS = 30;

/** A sound file of 16-bit samples, the form speech servers accept everywhere. */
export function toWav(audio: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(44 + audio.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  out.setUint32(4, 36 + audio.length * 2, true);
  text(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, SAMPLE_RATE, true);
  out.setUint32(28, SAMPLE_RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, 'data');
  out.setUint32(40, audio.length * 2, true);
  audio.forEach((s, i) => out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, s)) * 32767), true));
  return new Uint8Array(out.buffer);
}
/** From 16-bit samples, which is how sound travels between JellyMind's parts. */
export const fromPcm = (bytes: Uint8Array): Float32Array => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Float32Array.from({ length: bytes.byteLength >> 1 }, (_, i) => view.getInt16(i * 2, true) / 32768);
};

/** Silence and clicks make a speech model invent words, so they never reach it. */
export function hasSpeech(audio: Float32Array): boolean {
  if (audio.length < SAMPLE_RATE * 0.25) return false;
  const frame = SAMPLE_RATE / 50;
  let loud = 0;
  for (let i = 0; i + frame <= audio.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) sum += (audio[j] ?? 0) ** 2;
    if (Math.sqrt(sum / frame) > 0.008) loud++;
  }
  return loud >= 6;
}

/**
 * The AI server when it has a speech model, with the built-in one behind it. That one is only loaded
 * when somebody first speaks. Undefined when there is neither.
 */
export function recogniserFor(
  server: Recogniser | undefined, builtIn: (() => Promise<Recogniser | undefined>) | undefined,
): Recogniser | undefined {
  if (!server && !builtIn) return undefined;
  let local: Promise<Recogniser | undefined> | undefined;
  return {
    name: server?.name ?? 'local',
    transcribe: async (audio, signal) => {
      if (!hasSpeech(audio)) return '';
      try {
        if (server) return await server.transcribe(audio, signal);
      } catch (e) {
        if (signal?.aborted || !builtIn) throw e;
      }
      const model = await (local ??= (builtIn as NonNullable<typeof builtIn>)());
      if (!model) throw new Error('The speech model did not start');
      return model.transcribe(audio, signal);
    },
  };
}
