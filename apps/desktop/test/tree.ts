/**
 * What a screen reader is given: the accessibility tree that Chromium builds of the window. Read from Chromium itself, so
 * a name is what it works out from the labels, the text and the rest, and not what the code meant it to be.
 */
import type { CDPSession, Page } from 'playwright-core';

export interface Node { role: string; name: string; description: string; value: string; states: string[]; focusable: boolean; depth: number; parent: Node | undefined }

interface Raw {
  nodeId: string; ignored: boolean; parentId?: string; childIds?: string[];
  role?: { value: string }; name?: { value: string }; description?: { value: string }; value?: { value: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
}
const STATES = ['checked', 'pressed', 'selected', 'expanded', 'disabled', 'level', 'valuetext', 'live', 'modal', 'hasPopup', 'focused'];
const sessions = new WeakMap<Page, Promise<CDPSession>>();

/** Everything a screen reader gets to, from the top down. */
export async function tree(page: Page): Promise<Node[]> {
  let session = sessions.get(page);
  if (!session) sessions.set(page, (session = page.context().newCDPSession(page)));
  const { nodes } = (await (await session).send('Accessibility.getFullAXTree')) as unknown as { nodes: Raw[] };
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const found: Node[] = [];
  const walk = (raw: Raw | undefined, depth: number, parent: Node | undefined) => {
    if (!raw) return;
    let here = parent;
    let deeper = depth;
    const role = raw.role?.value ?? '';
    if (!raw.ignored && !['none', 'generic', 'InlineTextBox', 'LineBreak'].includes(role)) {
      const has = new Map(raw.properties?.map((p) => [p.name, p.value.value]));
      here = {
        role, depth, parent, name: (raw.name?.value ?? '').trim(), description: (raw.description?.value ?? '').trim(), value: String(raw.value?.value ?? ''),
        states: STATES.flatMap((s) => (has.has(s) && has.get(s) !== false && has.get(s) !== 'false' ? [`${s}=${String(has.get(s))}`] : has.has(s) && ['checked', 'pressed', 'expanded'].includes(s) ? [`${s}=false`] : [])),
        focusable: has.get('focusable') === true,
      };
      found.push(here);
      deeper++;
    }
    for (const id of raw.childIds ?? []) walk(byId.get(id), deeper, here);
  };
  walk(nodes.find((n) => !n.parentId), 0, undefined);
  return found;
}

/** The tree as text, to read by eye. */
export const outline = (nodes: readonly Node[]): string => nodes.filter((n) => n.role !== 'StaticText' || n.name !== n.parent?.name)
  .map((n) => `${'  '.repeat(n.depth)}${n.role} "${n.name}"${n.value ? ` = ${n.value}` : ''}${n.description ? ` (${n.description})` : ''}${n.states.length ? ` [${n.states.join(', ')}]` : ''}`).join('\n');

/** Where the focus is put when a page opens. They are no controls, and the page says what they are. */
const PLACES = ['RootWebArea', 'main', 'heading', 'region', 'dialog', 'alertdialog'];
/** Names that would be read out and tell nobody anything. */
const EMPTY = /^(?:button|link|image|icon|menu|more|open|x|[^\p{L}\p{N}]+)$/iu;

/** What is wrong on this screen, in words. Empty when nothing is. */
export async function faults(page: Page): Promise<string[]> {
  const nodes = await tree(page);
  const wrong: string[] = [];
  const where = (n: Node) => {
    const path: string[] = [];
    for (let p = n.parent; p && path.length < 3; p = p.parent) if (p.name) path.push(`${p.role} "${p.name.slice(0, 40)}"`);
    return path.join(' in ') || 'the page';
  };
  // A part that folds out is named by the control that does it.
  const unfolds = (n: Node) => nodes.some((x) => x.parent === n && x.role === 'DisclosureTriangle');
  for (const n of nodes) {
    if (n.focusable && !PLACES.includes(n.role) && !n.name) wrong.push(`a ${n.role} without a name, in ${where(n)}`);
    else if (n.focusable && !PLACES.includes(n.role) && EMPTY.test(n.name)) wrong.push(`a ${n.role} called only "${n.name}", in ${where(n)}`);
    if (['image', 'img'].includes(n.role) && !n.name) wrong.push(`a picture without words, in ${where(n)}`);
    if (['heading', 'dialog', 'alertdialog', 'radiogroup', 'tablist', 'tabpanel', 'grid', 'group', 'region'].includes(n.role) && !n.name && !unfolds(n)) wrong.push(`a ${n.role} without a name, in ${where(n)}`);
  }
  const count = (role: string, level?: number) => nodes.filter((n) => n.role === role && (!level || n.states.includes(`level=${level}`))).length;
  if (count('main') !== 1) wrong.push(`${count('main')} main parts`);
  if (count('heading', 1) !== 1) wrong.push(`${count('heading', 1)} headings of the first level: ${nodes.filter((n) => n.role === 'heading' && n.states.includes('level=1')).map((n) => n.name).join(', ')}`);
  // What a mouse can press but the keyboard never gets to. A label is pressed for its field.
  wrong.push(...(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('body *')].flatMap((e) => {
    if (getComputedStyle(e).cursor !== 'pointer' || !e.checkVisibility() || e.closest('[inert]')) return [];
    const control = e.closest('button, a[href], input, select, summary, label');
    if (control && !(control.getAttribute('tabindex') === '-1' && !control.closest('.preview, .shelf-arrow'))) return [];
    return control === e || !control ? [`only a mouse gets to "${(e.getAttribute('aria-label') ?? e.textContent ?? '').slice(0, 40)}"`] : [];
  }))));
  return [...new Set(wrong)];
}

/** Two controls or more that are called the same, though they are about different things. */
export async function alike(page: Page, within: string): Promise<string[]> {
  const names = await page.locator(within).getByRole('button').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? e.textContent ?? ''));
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
}
