/** The values of docs/design/DESIGN.md. Type is 1.5 times the desktop's, in units of two pixels on a 1080p screen. */
export const color = {
  primary: '#3FE0C5', onPrimary: '#06231F', secondary: '#A48CFF', background: '#0A0C10', surface: '#12151C', raised: '#1A1E28', overlay: '#232836',
  outline: '#2C3242', text: '#F3F5F9', soft: '#A6AEBF', muted: '#8F97AB', warning: '#FBBF24', error: '#F87171',
} as const;
export const type = {
  hero: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -0.6, color: color.text },
  large: { fontSize: 24, lineHeight: 29, fontWeight: '700', color: color.text },
  medium: { fontSize: 17, lineHeight: 21, fontWeight: '700', color: color.text },
  title: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: color.text },
  body: { fontSize: 13, lineHeight: 19, color: color.soft },
  /** 24 pixels: nothing on a television is smaller. */
  small: { fontSize: 12, lineHeight: 16, color: color.soft },
} as const;

export const screen = { width: 960, height: 540 };
/** Televisions may cut off the edges: 5% on each side stays free of anything that matters. */
export const safe = { x: 48, y: 27 };
/** Where the pages begin, to the right of the menu. */
export const PAGE = 104;
/** Room around a card for its ring, and for growing when it has the focus. */
export const ROOM = 12;
