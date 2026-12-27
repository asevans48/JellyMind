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
