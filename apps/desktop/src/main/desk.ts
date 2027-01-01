import type { AiProvider } from '@jellymind/ai';
import { Refusal, Runner, type Desk, type Entry, type ListKind, type SortBy, type World } from '@jellymind/agents';
import { episodeCode, type Card, type Channel } from '@jellymind/app-logic';
import { TitleIndex, plain, type IndexItem } from '@jellymind/core';
import { draftOf, workOut } from './channel-job.ts';
import { ask, LONGEST, swapped, think, type ChannelService, type LibraryService, type Mind } from '@jellymind/viewer';
import type { JsonFile } from './store-file.ts';

/** Sure enough of a name with a slip in it, when it could also be a description. */
const NAMED = 0.75;

const entry = (c: Card): Entry =>
  c.type === 'Episode' ? { id: c.id, title: [episodeCode(c), c.title].filter(Boolean).join(' '), ...(c.seriesTitle ? { series: c.seriesTitle } : {}) } : { id: c.id, title: c.title };

interface Needs {
  library: LibraryService;
  channels: ChannelService;
  mind(): Mind & { view(): { usable: boolean } };
  llm(): Pick<AiProvider, 'chatJson'> | undefined;
  file: JsonFile<Desk>;
  changed(): void;
  /** Lists were changed. */
  listsChanged(): void;
  explain(e: unknown): string;
}

/** Playlists hold what can be played, so a show goes in as its episodes. */
async function playable(library: LibraryService, cards: Card[], kind: ListKind, whole: boolean): Promise<Entry[]> {
  if (kind === 'collection') return cards.filter((c) => c.type !== 'Episode').map(entry);
  const shows = cards.some((c) => c.type !== 'Series') && !whole ? [] : cards.filter((c) => c.type === 'Series');
  const out: Entry[] = [];
  for (const c of cards) {
    if (c.type !== 'Series') out.push(entry(c));
    else if (shows.includes(c)) out.push(...(await library.episodes(c.id)).map((e) => entry(library.card(e))));
  }
  return out;
}

/** Tasks and agents for the console, working on this viewer's lists. */
export function openDesk({ library, channels, mind, llm, file, changed, listsChanged, explain }: Needs): Runner {
  const byName = () => {
    // The library's own titles, so a name works before the index is ready.
    const cards = library.titles();
    const index = new TitleIndex(cards.map((c) => ({ id: c.id, type: c.type, title: c.title, year: c.year, rating: c.rating }) as IndexItem));
    const find = (name: string, atLeast: number): Card | undefined => {
      const year = Number(/\((\d{4})\)\s*$/.exec(name)?.[1]);
      const bare = name.replace(/\s*\(\d{4}\)\s*$/, '');
      const all = index.find(bare, { atLeast, limit: 5 });
      const best = (year && all.find((f) => f.score >= 0.95 && f.item.year === year)) || all[0];
      return best && cards.find((c) => c.id === best.item.id);
    };
    return find;
  };
  const world: World = {
    lists: () => library.lists.map((l) => ({
      id: l.id, kind: l.kind, title: l.title, smart: l.smart, local: l.local ?? false,
      items: l.items.map((id) => {
        const card = library.known(id);
        return card ? entry(card) : { id, title: 'Unknown title' };
      }),
    })),
    rules: () => library.rules,
    find: async (text, { kind, within }) => {
      const core = mind();
      if (!core.view().usable) throw new Refusal('Your library is still being read. Try again when that is done, or use the names of titles');
      let answer = await ask(core, library, text, { within });
      if (!answer.sure) answer = (await think(core, library, text, undefined, within).catch(() => undefined)) ?? answer;
      const { plan } = answer;
      const described = plan.semanticQuery !== null || plan.lexicalQuery !== null || plan.referenceTitle !== null;
      // What is left out by its mood is a guess as well.
      const certain = !described && !plan.avoid.length && !answer.unmet;
      if (described && !within && text.split(' ').length <= 5) {
        const meant = byName()(text, NAMED);
        // "play …" and the like name a title; so does a name with a slip in it.
        if (meant && plan.referenceTitle === null) return { entries: await playable(library, [meant], kind, true), certain: true };
      }
      const cards = (answer.titles.length ? answer.titles : answer.episodes).map((m) => m.card);
      const ids = within && new Set(within);
      if (ids) return { entries: [...answer.titles, ...answer.episodes].map((m) => entry(m.card)).filter((e) => ids.has(e.id)), certain };
      return { entries: await playable(library, cards, kind, plan.filters.types.includes('Series')), certain };
    },
    named: async (names, kind) => {
      const find = byName();
      const cards = names.map((n) => find(n, 0.95));
      return { entries: await playable(library, cards.filter((c) => c !== undefined), kind, true), missing: names.filter((_, i) => !cards[i]) };
    },
    suit: async (entries, kind) => {
      const cards = entries.flatMap((e) => library.known(e.id) ?? []);
      // A collection holds shows, not their episodes.
      const whole = kind === 'playlist' ? cards : [...new Map(cards.map((c) => [c.seriesId ?? c.id, library.known(c.seriesId ?? c.id) ?? c])).values()];
      return playable(library, whole, kind, true);
    },
    sort: (ids, by) => {
      const cards = ids.map((id) => ({ id, card: library.known(id) }));
      const value: Record<SortBy, (c: Card | undefined) => number | string> = {
        newest: (c) => -(c?.year ?? 0), oldest: (c) => c?.year ?? 9999, rating: (c) => -(c?.rating ?? 0), title: (c) => plain(c?.title ?? '').replace(/^(the|a|an) /, ''),
        shortest: (c) => c?.duration ?? Infinity, longest: (c) => -(c?.duration ?? 0), random: () => Math.random(),
      };
      const of = cards.map((c) => ({ id: c.id, v: value[by](c.card) }));
      return of.toSorted((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : 0)).map((x) => x.id);
    },
    apply: async (change) => {
      try {
        return await library.applyChange(change);
      } finally {
        // Also after a failure, which may have come half way.
        await library.reloadLists().catch(() => {});
        listsChanged();
      }
    },
    channel: (step, loose) => workOut(step, loose, { titles: library.titles(), channels, find: byName() }),
    makeChannel: async (plan) => channels.save(draftOf(plan)),
    channels: () => channels.kept(),
    automatic: async () => (await channels.list()).flatMap((c) => (c.automatic ? [c.channel.title] : [])),
    onChannel: async (which) => {
      const channel = typeof which === 'string' ? channels.one(which) : draftOf(which);
      if (!channel) throw new Refusal('That channel is not there any more');
      const some = (cards: readonly Card[]) => cards.map((c) => ({ ...entry(c), ...(c.year ? { year: c.year } : {}) }));
      return { on: some(await channels.preview(channel)), off: some(channel.without?.flatMap((id) => library.known(id) ?? []) ?? []), starts: channel.alike ? channel.items : [] };
    },
    slip: (name, among) => {
      const best = new TitleIndex(among.map((e) => ({ id: e.id, title: e.title }) as IndexItem)).find(name, { atLeast: NAMED, limit: 1 })[0];
      return best && among.find((e) => e.id === best.item.id);
    },
    applyChannel: async ({ id, title, renamedFrom, off = [], back = [], deleted }) => {
      const now = channels.one(id);
      if (!now) {
        if (deleted) return undefined;
        throw new Refusal('That channel is not there any more');
      }
      if (deleted) await channels.remove(id);
      // The rest of it as it is now, which may be newer than what the viewer was shown.
      else {
        const without = [...new Set([...(now.without ?? []), ...off.map((e) => e.id)])].filter((x) => !back.some((e) => e.id === x));
        await channels.save({ ...now, ...(renamedFrom === undefined ? {} : { title }), ...(off.length || back.length ? { without } : {}) });
      }
      return deleted ? swapped(now, Infinity, LONGEST) : undefined;
    },
    restoreChannel: async (was) => {
      const channel = swapped(was as Channel, LONGEST, Infinity);
      if (channels.one(channel.id)) throw new Refusal(`“${channel.title}” is back already`);
      await channels.save(channel);
    },
    offer: async (request) => {
      const titles = library.titles();
      return { genres: [...new Set(titles.flatMap((c) => c.genres))].toSorted(), titles: await channels.namesFor(request) };
    },
    llm, changed, explain, ready: () => mind().view().usable, save: (desk) => file.write(desk),
  };
  return new Runner(world, file.read());
}
