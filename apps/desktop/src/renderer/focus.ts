import { announce } from './announce.tsx';

const FOCUSABLE = 'button:not(:disabled):not([tabindex="-1"]), select, input, a[href]';

/** Arrow keys move to the nearest control in that direction, as a remote would. */
export function moveFocus(e: KeyboardEvent): void {
  const axis = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  const from = document.activeElement;
  if (!axis || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
  if (from instanceof HTMLSelectElement || (axis[0] && from?.matches('.track')) || (from instanceof HTMLInputElement && (axis[0] || from.type === 'range'))) return;
  const [dx = 0, dy = 0] = axis;
  const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el !== from && el.offsetParent);
  // The page scrolls as usual until something has focus. After a click, a heading has it only to be read out.
  if (!from || from === document.body || (from.tagName === 'H1' && !byKeys)) return;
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

/** Whether the last thing pressed was a key. */
let byKeys = false;
/** What had the focus, the latest last. */
let trail: { el: HTMLElement; inside: HTMLElement[]; box: DOMRect }[] = [];
/** A control on a page that was left, to find it again on the way back. Its place among those called the same is counted. */
export interface Spot { name: string; nth: number }
let wanted: { spot: Spot | undefined; until: number } | undefined;
let waiting: ReturnType<typeof setTimeout> | undefined;
/** The focus was given up on purpose, by a click beside everything or by Escape. */
let letGo = false;

const usable = (el: HTMLElement) => el.isConnected && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length > 0;
/** Up to the first comma, and without "Resume". The rest changes, such as "watched". */
const nameOf = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/^(?:Play|Resume) /, '').split(',')[0] ?? '';
const named = (name: string) => [...document.querySelectorAll<HTMLElement>(`main :is(${FOCUSABLE})`)].filter((el) => nameOf(el) === name);
/** The page only follows for somebody at the keyboard. Under a hand on the mouse it stays where it is. */
const focus = (el: HTMLElement) => el.focus({ preventScroll: !byKeys || el.tagName === 'H1' || el.matches('.player'), focusVisible: byKeys } as FocusOptions);

/** For the way back to this page. */
export function spotNow(): Spot | undefined {
  wanted = undefined;
  const el = trail.at(-1)?.el;
  if (!el?.closest('main') || el.tagName === 'H1') return undefined;
  const name = nameOf(el);
  return { name, nth: named(name).indexOf(el) };
}
/** The page that comes next is an earlier one, which was left from there. */
export const returnTo = (spot: Spot | undefined): void => void (wanted = { spot, until: Date.now() + 1500 });

let landing = false;
/** For what leaves the page from outside of it, such as an idea under the prompt. */
export function landNext(): void {
  landing = true;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
/** Whether the viewer is at the keyboard. After a click, the space bar is meant for the film and not for a button. */
export const usingKeys = (): boolean => byKeys;

/** On a page that has just come: where it was left, or else its heading, which says what it is. */
function land(): boolean {
  const { spot, until } = (wanted ??= { spot: undefined, until: Date.now() + 1500 });
  const there = spot && (named(spot.name)[spot.nth] ?? named(spot.name)[0]);
  const late = Date.now() > until;
  // What the page shows may still be on its way.
  const to = there ?? (spot && !late ? undefined : document.querySelector<HTMLElement>('.shell:not([inert]) main h1, .connect h1'));
  if (!to && !late) {
    clearTimeout(waiting);
    waiting = setTimeout(keep, 200);
    return false;
  }
  wanted = undefined;
  if (!to) return true;
  if (to.tagName === 'H1') to.tabIndex = -1;
  focus(to);
  return true;
}

/** Puts the focus somewhere sensible when what had it is gone, so that nobody has to start again at the top. */
function keep(): void {
  const active = document.activeElement;
  if (active && active !== document.body) return void (landing = false);
  if (landing) {
    if (land()) [landing, trail] = [false, trail.slice(-1)];
    return;
  }
  const lost = trail.at(-1);
  if (!lost) return;
  const { el, inside, box } = lost;
  if (el.isConnected) {
    // A button is off while its work is done. A player covers the page for as long as it is open.
    if (usable(el) && !letGo) focus(el);
    return;
  }
  const page = inside.find((x) => x.matches('main'));
  if (page && !page.isConnected && !page.matches('.player')) {
    if (land()) trail = trail.slice(-1);
    return;
  }
  // The nearest control in what is left of its surroundings.
  for (const part of inside) {
    // Of the player, the keys work anywhere.
    if (part.matches('main.player') && part.isConnected) return focus(part);
    if (part.matches('main, .nav') || part.querySelector('main')) break;
    if (!part.isConnected || (!byKeys && part.closest('.player'))) continue;
    const near = [...part.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(usable).map((x) => {
      const b = x.getBoundingClientRect();
      return { x, far: Math.hypot(b.left - box.left, b.top - box.top) };
    }).toSorted((a, b) => a.far - b.far)[0];
    if (near) return focus(near.x);
  }
  // Else where the viewer was before, such as the card that a film was started from.
  trail = trail.filter((t) => t.el.isConnected);
  const before = trail.findLast((t) => usable(t.el));
  if (before) focus(before.el);
  else land();
}

/** Follows the focus for as long as the window is open. */
export function keepFocus(): () => void {
  const onFocus = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement) || target === document.body) return;
    letGo = false;
    const inside: HTMLElement[] = [];
    for (let p = target.parentElement; p && p !== document.body; p = p.parentElement) inside.push(p);
    // One place in the player is enough: what it was opened from must not drop out.
    const old = (el: HTMLElement) => el === target || (target.closest('.player') && el.matches('.player, .player *'));
    trail = [...trail.filter((t) => !old(t.el)).slice(-9), { el: target, inside, box: target.getBoundingClientRect() }];
  };
  const onBlur = ({ target, relatedTarget }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) return;
    // Beside the controls of the player its keys go on working, so there it means nothing.
    const inPlayer = !!target.closest('.player');
    letGo = !inPlayer && !relatedTarget && document.hasFocus();
    // What is taken off the page, or turned off, also loses the focus. That shows only now.
    setTimeout(() => {
      if (!usable(target)) letGo = false;
      else if (inPlayer && document.activeElement === document.body) trail = trail.filter((t) => t.el !== target);
      else if (letGo && trail.at(-1)?.el === target) trail = [];
    });
  };
  const onKey = (e: KeyboardEvent) => void (byKeys = !e.metaKey);
  const onPointer = () => void (byKeys = false);
  let page = '';
  let soon: ReturnType<typeof setTimeout> | undefined;
  const seen = new MutationObserver(() => {
    // Not at once: between two controls nothing has the focus for a moment.
    clearTimeout(soon);
    soon = setTimeout(keep);
    const name = document.querySelector('.shell:not([inert]) main h1, .connect h1, main.player [aria-level="1"], main.player h1')?.textContent ?? '';
    if (!name || name === page) return;
    page = name;
    document.title = `${name} - JellyMind`;
    // Chosen in the menu, where the focus stays.
    if (document.activeElement?.matches('.nav button')) announce(name);
  });
  seen.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'inert', 'hidden'] });
  addEventListener('focusin', onFocus);
  addEventListener('focusout', onBlur);
  addEventListener('keydown', onKey, true);
  addEventListener('pointerdown', onPointer, true);
  return () => {
    seen.disconnect();
    removeEventListener('focusin', onFocus);
    removeEventListener('focusout', onBlur);
    removeEventListener('keydown', onKey, true);
    removeEventListener('pointerdown', onPointer, true);
  };
}

/** Keeps Tab inside something that lies over the page, and moves through it with the arrow keys. */
export function within(box: HTMLElement | null, e: { key: string; shiftKey: boolean; preventDefault(): void }): void {
  const by = e.key === 'Tab' ? (e.shiftKey ? -1 : 1) : { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!by || !box) return;
  const all = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(usable);
  e.preventDefault();
  all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
}
