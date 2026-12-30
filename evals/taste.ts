/**
 * Do the recommendations fit the owner? Hides the titles they finished or saved most recently and
 * looks for them among the picks made from everything before. Reads the live server (GET only) and
 * prints counts and theme sizes. Theme names are only shown with --themes, on this screen.
 *   pnpm eval:taste [--themes]
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN, OpenAiCompatibleProvider } from '@jellymind/ai';
import { LocalEmbedder } from '@jellymind/ai/local';
import { tasteOf, type Card } from '@jellymind/app-logic';
import { loadConfig } from '@jellymind/contracts';
import { Core, type IndexItem } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { indexPages } from '@jellymind/sync';
import { LibraryService } from '@jellymind/viewer';

const root = join(import.meta.dirname, '..');
const config = loadConfig(process.env);
if (!config.jellyfin.readOnly) throw new Error('Needs read-only mode');
const client = new JellyfinClient(config.jellyfin, { deviceId: 'jellymind-eval', deviceName: 'JellyMind eval', version: '0' });
await client.connect();
const library = new LibraryService(client);
await library.load();
const view = await library.view();
const items: IndexItem[] = [];
for await (const page of indexPages(client, library.indexed.libraries, library.indexed.collections)) {
  if (page.some((i) => i.type === 'Episode')) break;
  items.push(...page);
}
mkdirSync(join(root, '.eval'), { recursive: true });
const embedder = await LocalEmbedder.open(join(root, 'models', BUILT_IN.name), BUILT_IN);
const store = await DuckDbStore.open({ path: join(root, '.eval/taste.duckdb'), ftsExtension: ftsExtensionIn(join(root, 'vendor')) });
const llm = process.argv.includes('--themes') && config.ai?.llm ? new OpenAiCompatibleProvider(config.ai) : undefined;
let renamed: () => void = () => {};
const named = new Promise<void>((r) => (renamed = r));
const core = await Core.open({ store, embedders: [embedder], llm, onThemes: () => renamed() });
await core.put(items);
await core.settle(items.map((i) => i.id));
await core.embedded();

const now = Date.now();
const recent = (list: Card[]) => list.toSorted((a, b) => (b.lastPlayed ?? '').localeCompare(a.lastPlayed ?? ''));
const finished = recent(view.titles.filter((c) => c.played && !c.favourite));
const saved = view.titles.filter((c) => c.favourite);
console.log(`${items.length} titles: ${finished.length} finished, ${saved.length} saved, ${view.finish.length + view.next.length} in progress`);

async function heldOut(name: string, all: Card[], hidden: Card[]): Promise<void> {
  const hide = new Set(hidden.map((c) => c.id));
  // As the app would have seen it before: the hidden titles look untouched.
  const titles = all.map((c) => (hide.has(c.id) ? { ...c, played: false, favourite: false, position: 0 } : c));
  const taste = tasteOf({ ...view, titles, next: view.next.filter((c) => !hide.has(c.seriesId ?? '')) }, now);
  const home = await core.home(taste);
  const open = titles.filter((c) => !taste.exclude.includes(c.id));
  const at = (ids: string[], k: number) => ids.slice(0, k).filter((id) => hide.has(id)).length;
  const picks = (home?.picks ?? []).map((p) => p.id);
  const byRating = open.toSorted((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).map((c) => c.id);
  // 0.5 is what chance gives: how often a hidden title fits better than one the viewer has not touched.
  const fits = open.filter((c) => !hide.has(c.id)).map((c) => home?.fit[c.id] ?? 0);
  const auc = hidden.reduce((s, h) => s + fits.filter((f) => f < (home?.fit[h.id] ?? 0)).length / (fits.length || 1), 0) / (hidden.length || 1);
  console.log(`${name}: ${hidden.length} hidden of ${open.length}. In the top 24: picks ${at(picks, 24)}, by rating ${at(byRating, 24)}, by chance ${((24 * hidden.length) / open.length).toFixed(1)}. Fits better than an untouched title ${(auc * 100).toFixed(0)}% of the time`);
}
const fifth = (list: Card[]) => list.slice(0, Math.max(1, Math.round(list.length / 5)));
if (finished.length > 4) await heldOut('Finished', view.titles, fifth(finished));
if (saved.length > 4) for (const part of [0, 1]) await heldOut('Saved', view.titles, saved.filter((_, i) => i % 5 === part));
const home = await core.home(tasteOf(view, now));
console.log(`${home?.themes.length} themes hold ${home?.themes.reduce((s, t) => s + t.items.length, 0)} titles, sizes ${home?.themes.map((t) => t.items.length).join(' ')}; ${home?.because.length} "because" rows`);
if (llm) {
  await named;
  for (const t of await core.themes()) console.log(`  ${t.written ? '*' : ' '} ${t.name}${t.description ? ` — ${t.description}` : ''}`);
}
if (client.log.some((r) => r.method !== 'GET')) throw new Error('Something other than a read was sent');
console.log(`${client.log.length} requests, all GET`);
await core.close();
await embedder.close();
