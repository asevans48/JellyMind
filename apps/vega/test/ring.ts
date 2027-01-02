/** Finds the ring around what the remote stands on, in a picture of the screen. It is the only way to tell from outside whether anything has the focus. */
import { inflateSync } from 'node:zlib';

/** The app's primary colour, as `theme.ts` has it. */
const RING = [0x3f, 0xe0, 0xc5] as const;
/** Two pixels for each unit: the ring is this thick, and its straight sides are longer than anything else so thin. */
const [THICK, LONG] = [6, 30];

/** The pixels of a PNG as the emulator sends it: eight bits for each colour, not interlaced. */
function pixels(png: Buffer): { width: number; height: number; size: number; data: Buffer } {
  const [width, height, depth, kind] = [png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]];
  if (depth !== 8 || (kind !== 2 && kind !== 6) || png[28]) throw new Error('Not the kind of picture that is understood here');
  const size = kind === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const packed = inflateSync(Buffer.concat(parts));
  const line = width * size;
  const data = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const [filter, from, to] = [packed[y * (line + 1)] ?? 0, y * (line + 1) + 1, y * line];
    for (let x = 0; x < line; x++) {
      const left = x < size ? 0 : (data[to + x - size] as number);
      const up = y ? (data[to + x - line] as number) : 0;
      const corner = y && x >= size ? (data[to + x - line - size] as number) : 0;
      const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const guess = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? (a <= b && a <= c ? left : b <= c ? up : corner) : 0;
      data[to + x] = (packed[from + x] as number) + guess;
    }
  }
  return { width, height, size, data };
}

/** Where its left side begins, or undefined when nothing has a ring. */
export function ringIn(png: Buffer): { x: number; y: number } | undefined {
  const { width, height, size, data } = pixels(png);
  const lit = (x: number, y: number) => x >= 0 && x < width && RING.every((v, i) => Math.abs((data[(y * width + x) * size + i] as number) - v) < 12);
  const runs = new Map<number, number>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!lit(x, y)) {
        runs.delete(x);
        continue;
      }
      // A whole button in this colour is no ring.
      let across = 1;
      while (lit(x + across, y)) across++;
      for (let i = 1; i < across; i++) runs.delete(x + i);
      const long = across <= THICK ? (runs.get(x) ?? 0) + 1 : 0;
      runs.set(x, long);
      if (long >= LONG) return { x, y: y - LONG + 1 };
      x += across - 1;
    }
  }
  return undefined;
}
