import type { Core } from '@jellymind/core';
import { JellyfinClient } from '@jellymind/jellyfin';
import { MOCK_API_KEY, MockJellyfin, USER_ID } from '@jellymind/jellyfin-mock';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Reading, type ReadingOptions } from '../src/reading.ts';

const NEW = 'f'.repeat(32);
let mock: MockJellyfin;
let reading: Reading;
let log: string[];
let known: Set<string>;
/** Called while a reading is under way, after its titles were asked for. */
let during: () => void;
/** How many listened when each reading asked its first question. */
let listened: number[];
beforeEach(async () => {
  [log, known, during, listened] = [[], new Set(), () => {}, []];
  mock = await new MockJellyfin({ tells: true }).start();
});
afterEach(async () => {
  reading.stop();
  await reading.ended();
  await mock.stop();
});
async function start(more: Partial<ReadingOptions> = {}): Promise<void> {
  const client = new JellyfinClient({ url: mock.url, apiKey: MOCK_API_KEY, userId: USER_ID, readOnly: true, allowTranscode: false, allowSignIn: false }, { deviceId: 'test', deviceName: 'test', version: '0' });
  await client.connect();
  const ask = client.libraries.bind(client);
  vi.spyOn(client, 'libraries').mockImplementation(() => {
    listened.push(mock.listening);
    return ask();
  });
  const items = new Map<string, unknown>();
  const core = {
    items,
    put: async (all: { id: string }[]) => {
      during();
      for (const i of all) items.set(i.id, i);
      return 0;
    },
    settle: async (ids: string[]) => {
      for (const id of items.keys()) if (!ids.includes(id)) items.delete(id);
      known = new Set(ids);
    },
  } as unknown as Core;
  reading = new Reading({ client, core, changed: () => {}, log: (l) => log.push(l), soonMs: 50, ...more });
}
const add = () => void mock.titles.push({ ...mock.titles.find((t) => t.Type === 'Movie')!, Id: NEW, Name: 'Entirely New' });
const quiet = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const once = (f: () => void) => () => {
  during = () => {};
  f();
};

it('listens before it reads, and reads once', async () => {
  await start();
  await reading.first;
  await quiet();
  expect(listened).toEqual([1]);
  expect(log).toHaveLength(1);
});
it('reads once more for a change that it is told of while it reads', async () => {
  during = once(() => {
    add();
    mock.tell({ added: [NEW] });
  });
  await start();
  await reading.first;
  await vi.waitFor(() => expect(known.has(NEW)).toBe(true));
  await quiet();
  expect(log).toHaveLength(2);
});
it('reads at once where nobody can listen, and once more when that works after all', async () => {
  mock.socket = 'refused';
  const from = performance.now();
  await start();
  await reading.first;
  // Not after the time that one which is silent gets.
  expect(performance.now() - from).toBeLessThan(2000);
  add();
  mock.socket = 'opens';
  await vi.waitFor(() => expect(known.has(NEW)).toBe(true), { timeout: 4000 });
  await quiet();
  expect(log).toHaveLength(2);
});
it('does not wait for long when there is no answer', async () => {
  mock.socket = 'silent';
  await start({ listenMs: 200 });
  await reading.first;
  expect(known.size).toBe(mock.titles.length);
  expect(mock.listening).toBe(0);
});
it('reads once more after the connection was lost, and not each time when that goes on', async () => {
  await start();
  await reading.first;
  mock.hangUp();
  add();
  await vi.waitFor(() => expect(known.has(NEW)).toBe(true), { timeout: 4000 });
  mock.hangUp();
  await vi.waitFor(() => expect(mock.listening).toBe(1), { timeout: 4000 });
  await quiet();
  expect(log).toHaveLength(2);
}, 12_000);
it('stops while it waits to listen, without reading', async () => {
  mock.socket = 'silent';
  await start();
  reading.stop();
  await reading.ended();
  expect(log).toEqual([]);
  expect(known.size).toBe(0);
});
