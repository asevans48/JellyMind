import { crc32, deflateSync } from 'node:zlib';

/** Abstract artwork drawn from the item id, so every invented title looks different. */
export function artwork(id: string, type: string): string {
  let seed = [...id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
  const next = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const [w, h] = type === 'Primary' ? [400, 600] : [1280, 720];
  const hue = next(360);
  const blob = () =>
    `<circle cx="${next(w)}" cy="${next(h)}" r="${60 + next(w / 3)}" fill="hsl(${hue + next(80)} 70% ${35 + next(30)}%)" opacity=".5" filter="url(#b)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><defs>
<linearGradient id="g" x2="0" y2="1"><stop stop-color="hsl(${hue} 50% 22%)"/><stop offset="1" stop-color="hsl(${hue + 50} 60% 8%)"/></linearGradient>
<filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${w / 16}"/></filter></defs>
<rect width="100%" height="100%" fill="url(#g)"/>${blob()}${blob()}${blob()}
<path d="M0 ${h * 0.8}Q${w * 0.3} ${h * 0.62} ${w * 0.55} ${h * 0.78}T${w} ${h * 0.72}V${h}H0Z" fill="#05070b" opacity=".85"/></svg>`;
}

const chunk = (name: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(name), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};
const channel = (hue: number, light: number, n: number): number => {
  const k = (n + hue / 30) % 12;
  return 255 * (light - 0.6 * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
};
/** The same idea as dots, for a television, which shows no SVG. Small, as the screen stretches it. */
export function paintedArtwork(id: string, type: string): Buffer {
  let seed = [...id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
  const next = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const [w, h] = type === 'Primary' ? [160, 240] : [320, 180];
  const hue = next(360);
  const lights = Array.from({ length: 3 }, () => ({ x: next(w), y: next(h), r: w * (0.25 + next(40) / 100), hue: hue + next(80), light: 0.35 + next(30) / 100 }));
  const rows = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0, at = 0; y < h; y++) {
    at++;
    for (let x = 0; x < w; x++) {
      const ground = y > h * (0.76 + 0.05 * Math.sin((x / w) * 7 + hue)) ? 0.25 : 1;
      for (const n of [0, 8, 4]) {
        let v = channel(hue + (50 * y) / h, 0.22 - (0.14 * y) / h, n);
        for (const l of lights) v += (channel(l.hue, l.light, n) - v) * 0.6 * Math.max(0, 1 - Math.hypot(x - l.x, y - l.y) / l.r);
        rows[at++] = v * ground;
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
