import { useSyncExternalStore } from 'react';

/** Read out by a screen reader and seen by nobody. */
let said = '';
let at = 0;
let clearing: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (text: string) => {
  said = text;
  listeners.forEach((f) => f());
};
/** Two things said within this time are read as one, as the second would take the place of the first before it was heard. */
const TOGETHER_MS = 400;

/** Says what changed by itself. Not for what the focus moves to, as that is read out anyway. */
export function announce(text: string): void {
  if (!text) return;
  const now = Date.now();
  const both = said && now - at < TOGETHER_MS && !said.includes(text) ? `${said}. ${text}` : text;
  at = now;
  clearTimeout(clearing);
  // The same words again are only read when the text differs.
  set(said === both ? `${both}\u00A0` : both);
  // Not to be found later by someone who reads through the page.
  clearing = setTimeout(() => set(''), 8000);
}

/** Always there and outside of everything else: a region that comes with its text is often not read, and neither is one that a player covers. */
export function Announcer() {
  const text = useSyncExternalStore((f) => {
    listeners.add(f);
    return () => listeners.delete(f);
  }, () => said);
  return <p className="unseen" id="said" aria-live="polite">{text}</p>;
}
