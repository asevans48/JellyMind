import type { Entry, ListChange, ListKind, ListState } from './types.ts';

/** A plain sentence for the viewer about something that cannot be done. */
export class Refusal extends Error {}

export interface Rules {
  /** The server's own lists may not be changed. */
  readOnly: boolean;
  /** The server has a place for collections. Making one where there is none would add a library. */
  collections: boolean;
}

export const same = (a: string, b: string) => plain(a) === plain(b);
/** Lower case, no accents or punctuation. */
export const plain = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A plain list name, without the words around it. */
export const listName = (s: string): string =>
  s.trim().replace(/^["“”']+|["“”']+$/g, '').replace(/^(?:the|my|our)\s+/i, '').replace(/^(?:playlist|collection)\s+(?=\S)/i, '')
    .replace(/(?<=\S)\s+(?:playlist|collection|list)$/i, '').replace(/^["“”']+|["“”']+$/g, '').trim();

type Working = ListState & { created?: true };

/** The lists as they would be. Nothing here touches the real ones. */
export class Draft {
  readonly #base: ReadonlyMap<string, ListState>;
  readonly #now: Map<string, Working>;
  readonly #rules: Rules;

  /** `pending` are changes worked out earlier, put on top of the lists as they are today. */
  constructor(lists: readonly ListState[], rules: Rules, pending: readonly ListChange[] = []) {
    this.#base = new Map(lists.map((l) => [l.id, l]));
    this.#now = new Map(lists.map((l) => [l.id, { ...l, items: [...l.items] }]));
    this.#rules = rules;
    for (const c of pending) this.#replay(c);
  }
  #replay(c: ListChange): void {
    if (c.created) {
      this.#now.set(c.id, { id: c.id, kind: c.kind, title: c.title, items: [...c.added], smart: false, local: this.#staysHere(c.kind), created: true });
      return;
    }
    if (!this.#now.has(c.id)) {
      if (c.deleted) return;
      throw new Refusal(`“${c.renamedFrom ?? c.title}” is not there any more`);
    }
    if (c.deleted) return this.delete(c.id);
    if (c.renamedFrom !== undefined) this.rename(c.id, c.title);
    if (c.removed.length) this.remove(c.id, c.removed.map((e) => e.id));
    if (c.added.length) this.add(c.id, c.added);
    if (c.order) this.order(c.id, c.order);
  }
  #staysHere(kind: ListKind): boolean {
    return this.#rules.readOnly || (kind === 'collection' && !this.#rules.collections);
  }

  get(id: string): ListState | undefined {
    return this.#now.get(id);
  }
  all(): ListState[] {
    return [...this.#now.values()];
  }
  /** By its name, or by part of it when only one list fits. */
  find(name: string): ListState | undefined {
    const forms = new Set([plain(name), plain(listName(name))].filter(Boolean));
    if (!forms.size) return undefined;
    const lists = this.all();
    // Of two with one name, the one that may be changed is meant.
    const exact = lists.filter((l) => forms.has(plain(l.title)));
    if (exact.length) return exact.find((l) => !this.#why(l)) ?? exact[0];
    const part = lists.filter((l) => [...forms].some((f) => f.length >= 3 && ` ${plain(l.title)} `.includes(` ${f} `)));
    return part.length === 1 ? part[0] : undefined;
  }

  /** Why a list may not be changed. */
  #why(l: Working): string | undefined {
    if (l.created || l.local) return undefined;
    if (l.smart) return `“${l.title}” is filled by rules on your server, which would undo any change`;
    if (this.#rules.readOnly) return `“${l.title}” is on your server, and read-only mode is on. You can make a new ${l.kind} from it, which stays on this device`;
    return undefined;
  }
  #open(id: string): Working {
    const l = this.#now.get(id);
    if (!l) throw new Refusal('That list is not there any more');
    const why = this.#why(l);
    if (why) throw new Refusal(why);
    return l;
  }

  create(kind: ListKind, title: string, items: readonly Entry[]): ListState {
    const there = this.all().find((l) => l.kind === kind && same(l.title, title));
    if (there) throw new Refusal(`There already is a ${kind} called “${there.title}”`);
    const l: Working = { id: `new:${crypto.randomUUID()}`, kind, title, items: [], smart: false, local: this.#staysHere(kind), created: true };
    this.#now.set(l.id, l);
    this.add(l.id, items);
    return l;
  }
  /** At the end, without what is already in it. Answers how many were new. */
  add(id: string, items: readonly Entry[]): number {
    const l = this.#open(id);
    const inside = new Set(l.items.map((e) => e.id));
    const fresh = items.filter((e) => !inside.has(e.id) && inside.add(e.id));
    l.items.push(...fresh);
    return fresh.length;
  }
  remove(id: string, ids: readonly string[]): number {
    const l = this.#open(id);
    const before = l.items.length;
    l.items = l.items.filter((e) => !ids.includes(e.id));
    return before - l.items.length;
  }
  /** Makes these the contents. What stays keeps its place. */
  keep(id: string, items: readonly Entry[]): void {
    const wanted = new Set(items.map((e) => e.id));
    this.remove(id, this.#open(id).items.map((e) => e.id).filter((e) => !wanted.has(e)));
    this.add(id, items);
  }
  rename(id: string, title: string): void {
    const l = this.#open(id);
    if (l.title === title) return;
    if (l.kind === 'collection' && !l.created && !l.local) throw new Refusal('JellyMind does not rename collections on your server, because Jellyfin treats that as editing its details');
    const other = this.all().find((o) => o.id !== id && o.kind === l.kind && same(o.title, title));
    if (other) throw new Refusal(`There already is a ${l.kind} called “${other.title}”`);
    l.title = title;
  }
  order(id: string, ids: readonly string[]): void {
    const l = this.#open(id);
    if (l.kind === 'collection' && !l.local && !l.created) throw new Refusal('Jellyfin puts the titles of a collection in order itself');
    const place = new Map(ids.map((x, i) => [x, i]));
    l.items = l.items.toSorted((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || 0);
  }
  delete(id: string): void {
    const l = this.#open(id);
    // The server would delete the folder of the collection, and on some set-ups the films are in it.
    if (l.kind === 'collection' && !l.created && !l.local) throw new Refusal('JellyMind does not delete collections on your server, because Jellyfin can delete files along with them');
    this.#now.delete(id);
  }

  /** What is different, list by list. */
  changes(): ListChange[] {
    const out: ListChange[] = [];
    for (const was of this.#base.values()) {
      if (!this.#now.has(was.id)) out.push({ id: was.id, kind: was.kind, title: was.title, local: was.local, deleted: true, added: [], removed: [], total: 0 });
    }
    for (const l of this.#now.values()) {
      const common = { id: l.id, kind: l.kind, title: l.title, local: l.local, total: l.items.length };
      if (l.created) {
        out.push({ ...common, created: true, added: [...l.items], removed: [] });
        continue;
      }
      const was = this.#base.get(l.id);
      if (!was) continue;
      const [before, after] = [new Set(was.items.map((e) => e.id)), new Set(l.items.map((e) => e.id))];
      const added = l.items.filter((e) => !before.has(e.id));
      const removed = was.items.filter((e, i) => !after.has(e.id) && was.items.findIndex((x) => x.id === e.id) === i);
      const plainly = [...was.items.filter((e) => after.has(e.id)), ...added].map((e) => e.id);
      const order = l.items.map((e) => e.id);
      const moved = plainly.join() !== order.join();
      const renamed = was.title !== l.title;
      if (added.length || removed.length || moved || renamed) out.push({ ...common, added, removed, ...(moved ? { order } : {}), ...(renamed ? { renamedFrom: was.title } : {}) });
    }
    return out;
  }
}
