const FOCUSABLE = 'button:not(:disabled):not([tabindex="-1"]), select, input, a[href]';

/** Arrow keys move to the nearest control in that direction, as a remote would. */
export function moveFocus(e: KeyboardEvent): void {
  const axis = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  const from = document.activeElement;
  if (!axis || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
  if (from instanceof HTMLSelectElement || (from instanceof HTMLInputElement && (axis[0] || from.type === 'range'))) return;
  const [dx = 0, dy = 0] = axis;
  const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el !== from && el.offsetParent);
  if (!from || from === document.body) {
    // The page scrolls as usual until something has focus.
    return;
  }
  const a = from.getBoundingClientRect();
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const el of all) {
    const b = el.getBoundingClientRect();
    const along = dx ? (dx > 0 ? b.left - a.right : a.left - b.right) : dy > 0 ? b.top - a.bottom : a.top - b.bottom;
    if (along < -4) continue;
    const across = dx
      ? Math.max(0, b.top - a.bottom, a.top - b.bottom) * 6
      : Math.max(0, b.left - a.right, a.left - b.right) * 2 + Math.abs(b.left - a.left) * 0.2;
    // The menu bar floats over the page, so it is only reached when nothing else lies that way.
    const cost = along + across + (el.closest('.nav') && !from.closest('.nav') ? 1e6 : 0);
    if (cost < score) [best, score] = [el, cost];
  }
  if (!best) return;
  e.preventDefault();
  best.focus({ preventScroll: true });
  best.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
}
