/**
 * Draws icon.svg as the icons of the Windows and the Linux app. macOS only, because `sips` does the drawing;
 * the results are committed. Run it again when the drawing changes. The icon of the macOS app is made when packaging.
 *   node apps/desktop/icon/render.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const work = mkdtempSync(join(tmpdir(), 'jellymind-icon-'));
const sips = (...args: string[]) => execFileSync('sips', args, { stdio: 'ignore' });

/** The picture as Windows keeps it in an icon: rows from the bottom up, then a mask that is not used, as the colours have their own. */
function bitmap(size: number, png: string): Buffer {
  const file = png.replace('.png', '.bmp');
  sips('-s', 'format', 'bmp', png, '--out', file);
  const bmp = readFileSync(file);
  if (bmp.readInt32LE(22) !== -size || bmp.readUInt16LE(28) !== 32 || bmp.readUInt32LE(54) !== 0xff0000) throw new Error('sips wrote another kind of bitmap than expected');
  const pixels = bmp.subarray(bmp.readUInt32LE(10));
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const rows = Array.from({ length: size }, (_, y) => pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4));
  return Buffer.concat([head, ...rows, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

try {
  const draw = (size: number) => {
    const png = join(work, `${size}.png`);
    sips('-s', 'format', 'png', '-z', String(size), String(size), join(here, 'icon.svg'), '--out', png);
    return png;
  };
  writeFileSync(join(here, 'icon.png'), readFileSync(draw(512)));

  const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
  // The largest is kept as a PNG, as Windows itself does, and the others as bitmaps, which older programs can read too.
  const pictures = sizes.map((s) => (s === 256 ? readFileSync(draw(s)) : bitmap(s, draw(s))));
  const list = Buffer.alloc(6 + 16 * sizes.length);
  list.writeUInt16LE(1, 2);
  list.writeUInt16LE(sizes.length, 4);
  let at = list.length;
  sizes.forEach((size, i) => {
    const entry = 6 + 16 * i;
    list.writeUInt8(size % 256, entry);
    list.writeUInt8(size % 256, entry + 1);
    list.writeUInt16LE(1, entry + 4);
    list.writeUInt16LE(32, entry + 6);
    list.writeUInt32LE(pictures[i]?.length ?? 0, entry + 8);
    list.writeUInt32LE(at, entry + 12);
    at += pictures[i]?.length ?? 0;
  });
  writeFileSync(join(here, 'icon.ico'), Buffer.concat([list, ...pictures]));
  console.log('drew icon.ico and icon.png');
} finally {
  rmSync(work, { recursive: true, force: true });
}
