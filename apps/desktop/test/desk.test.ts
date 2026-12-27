import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Desk } from '@jellymind/agents';
import type { QueryPlan } from '@jellymind/contracts';
import { readPrompt, TitleIndex, type IndexItem, type PlanAnswer } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import { assertMock, LIBRARY, MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Mind } from '../src/main/ask.ts';
import { openDesk } from '../src/main/desk.ts';
import { LibraryService } from '../src/main/library.ts';
import { LocalLists } from '../src/main/local-lists.ts';
import { Overlay } from '../src/main/overlay.ts';
import { JsonFile } from '../src/main/store-file.ts';

let mock: MockJellyfin;
let folder: string;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
  await assertMock(mock.url);
  folder = mkdtempSync(join(tmpdir(), 'jellymind-'));
});
afterEach(() => mock.stop());

const titles = new TitleIndex(LIBRARY.filter((i) => i.Type !== 'Episode').map((i) => ({ id: i.Id, type: i.Type, title: i.Name }) as IndexItem));
/** Reads for real, and finds by genre and kind only. */
const mind: Mind & { view(): { usable: boolean } } = {
  thinks: false, view: () => ({ usable: true }),
  read: async (text, lists) => readPrompt(text, { genres: ['Comedy', 'Drama', 'Mystery'], people: new Map(), titles, lists }),
  plan: async () => undefined,
  find: async (plan: QueryPlan, { only, not }) => {
    const f = plan.filters;
    const found = LIBRARY.filter((i) => i.Type !== 'Episode' && f.genres.every((g) => i.Genres?.includes(g)) && (!f.types.length || f.types.includes(i.Type)) &&
      (!only || only.includes(i.Id)) && !not?.includes(i.Id));
    return { titles: found.map((i) => ({ id: i.Id, score: 1, why: [] })), episodes: [], meaning: false } as unknown as PlanAnswer;
  },
};
async function open(readOnly: boolean, as = MOCK_USER) {
  const client = new JellyfinClient({ url: mock.url, readOnly, allowTranscode: false, allowSignIn: true }, { deviceId: 't', deviceName: 't', version: '0' });
  await client.signIn(as.username, as.password);
  const library = new LibraryService(client, new Overlay(), new Overlay(), new LocalLists(join(folder, 'lists.json')));
  await library.load();
  const signIns = mock.writes.length;
  const desk = openDesk({
    library, mind: () => mind, llm: () => undefined, file: new JsonFile<Desk>(join(folder, 'tasks.json')), changed: () => {}, listsChanged: () => {},
    explain: (e) => (e as Error).message,
  });
  const tell = async (text: string, save = true) => {
    const id = desk.start(text);
    await desk.idle();
    const task = () => desk.view().tasks.find((t) => t.id === id);
    if (save && task()?.state === 'waiting') {
      desk.approve(id);
      await desk.idle();
    }
    return { id, task: task() };
  };
  const list = (title: string) => library.lists.find((l) => l.title === title);
  const names = (title: string) => list(title)?.items.map((id) => library.known(id)?.title);
  return { library, desk, tell, list, names, writes: () => mock.writes.slice(signIns).map((r) => r.route) };
}

it('keeps lists on this device in read-only mode, and sends nothing', async () => {
  const { tell, names, list, desk, writes } = await open(true);
  expect((await tell('create a playlist called Laughs with comedy movies')).task?.state).toBe('done');
  await tell('add Hollow Pines to Laughs');
  await tell('sort Laughs by title');
  expect(names('Laughs')).toEqual(['Arrival', 'Corner Bakery', 'Frost Line', 'Late Shift', 'The Quarry', 'Raincheck', 'Spare Keys']);
  await tell('remove the Comedy movies from Laughs and rename it to Pines');
  expect(names('Pines')).toEqual(['Arrival', 'Frost Line', 'The Quarry']);
  expect((await tell('add Night Ferry to Lost at Sea')).task?.state).toBe('failed');
  await tell('make a collection called Seas with Night Ferry, Low Tide');
  expect(list('Seas')).toMatchObject({ kind: 'collection', local: true });
  await tell('make a playlist called Copy with everything in Lost at Sea');
  expect(names('Copy')).toEqual(names('Lost at Sea'));
  expect(writes()).toEqual([]);

  // After a restart both are still there, and so is the history.
  const again = await open(true);
  expect(again.names('Pines')).toEqual(['Arrival', 'Frost Line', 'The Quarry']);
  expect(again.desk.view().tasks).toHaveLength(desk.view().tasks.length);
  await again.tell('delete Pines');
  expect(again.list('Pines')).toBeUndefined();
});

it('changes playlists on the server, only after approval', async () => {
  const { tell, names, writes, desk } = await open(false);
  const { id, task } = await tell('create a playlist called Laughs with comedy movies', false);
  expect(task).toMatchObject({ state: 'waiting', changes: [{ local: false, added: { length: 4 } }] });
  expect(writes()).toEqual([]);
  desk.approve(id);
  await desk.idle();
  expect(writes()).toEqual(['POST /Playlists']);
  // Read back without an API key, because JellyMind knows what it made.
  expect(names('Laughs')).toHaveLength(4);
  await tell('remove Late Shift from Laughs and add Signal North to it and rename it to Mixed');
  expect(mock.contents('Mixed')).toEqual(['Spare Keys', 'Corner Bakery', 'Raincheck', 'Icebound', 'Static', 'Thaw']);
  await tell('sort Mixed by title');
  expect(mock.contents('Mixed')).toEqual(['Corner Bakery', 'Icebound', 'Raincheck', 'Spare Keys', 'Static', 'Thaw']);
  expect((await open(false)).names('Mixed')).toHaveLength(6);
  await tell('delete Mixed');
  expect(mock.contents('Mixed')).toBeUndefined();
});

it('changes collections on the server, and never deletes one', async () => {
  const { tell, writes } = await open(false);
  await tell('make a collection called Seas with Night Ferry and Low Tide');
  await tell('add Cold Pier to Seas and remove Low Tide from it');
  expect(mock.contents('Seas')).toEqual(['Night Ferry', 'Cold Pier']);
  const before = writes().length;
  expect((await tell('delete the Seas collection')).task).toMatchObject({ state: 'failed', changes: [] });
  expect((await tell('add Night Ferry to Deep Space')).task?.log.at(-1)?.text).toContain('rules on your server');
  expect(writes()).toHaveLength(before);
});

it('says so when the account may not make a collection', async () => {
  const { tell } = await open(false, { username: 'child', password: 'child' });
  const { task } = await tell('make a collection called Mine with Cold Pier');
  expect(task?.state).toBe('waiting');
  expect(task?.log.at(-1)?.who).toBe('problem');
});
