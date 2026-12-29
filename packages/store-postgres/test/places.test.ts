import { Gate, type Kind, type Resource } from '@jellymind/ai';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PostgresStore } from '../src/index.ts';
import { pglite } from './pglite.ts';

let store: PostgresStore;
beforeAll(async () => {
  store = await PostgresStore.open({ db: await pglite(), placeMs: 300 });
});
afterAll(() => store.close());

const model = (key: string, set = 2): Resource => ({ key, name: key, job: 'llm', at: 'own', set });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('gives out no more places than there are, to two processes at once', async () => {
  const gates = [new Gate({ places: store.places }), new Gate({ places: store.places })];
  let running = 0;
  let most = 0;
  const ran = [0, 0];
  await Promise.all(Array.from({ length: 24 }, (_, i) => gates[i % 2]?.run(model('both', 3), { kind: 'question', viewer: `v${i % 3}` }, async () => {
    most = Math.max(most, ++running);
    ran[i % 2] = (ran[i % 2] ?? 0) + 1;
    await wait(20);
    running--;
    if (i % 5 === 0) throw new Error('broken');
  }).catch((e: Error) => expect(e.message).toBe('broken'))));
  expect(most).toBe(3);
  expect(ran).toEqual([12, 12]);
  await Promise.all(gates.map((g) => g.close()));
  // Nothing is left behind.
  expect(await store.places.take('both', 'x', 1, false)).toBe(1);
});
it('puts viewers of one process before background work of another, and leaves them the last place', async () => {
  const [a, b] = [new Gate({ places: store.places }), new Gate({ places: store.places })];
  const started: string[] = [];
  const end = new Map<string, () => void>();
  const ask = (gate: Gate, name: string, kind: Kind) => gate.run(model('order'), { kind, viewer: name }, () => new Promise<void>((r) => {
    started.push(name);
    end.set(name, r);
  }));
  const all = [ask(a, 'background 1', 'genres'), ask(b, 'background 2', 'genres')];
  await wait(100);
  expect(started).toHaveLength(1);
  all.push(ask(a, 'viewer 1', 'question'));
  await vi.waitFor(() => expect(started).toContain('viewer 1'));
  all.push(ask(b, 'viewer 2', 'question'));
  await wait(50);
  end.get(started[0] ?? '')?.();
  await vi.waitFor(() => expect(started).toHaveLength(3));
  expect(started[2]).toBe('viewer 2');
  end.get('viewer 1')?.();
  end.get('viewer 2')?.();
  await vi.waitFor(() => expect(started).toHaveLength(4));
  end.get(started[3] ?? '')?.();
  await Promise.all(all);
  await Promise.all([a.close(), b.close()]);
});
it('frees the places of a process that died, and not of one that is still working', async () => {
  expect(await store.places.take('dead', 'gone', 2, false)).toBe(1);
  expect(await store.places.take('dead', 'working', 2, false)).toBe(2);
  const gate = new Gate({ places: store.places });
  const from = performance.now();
  const renewing = setInterval(() => void store.places.keep('dead', 'working'), 100);
  await gate.run(model('dead'), { kind: 'question' }, async () => {});
  expect(performance.now() - from).toBeGreaterThan(200);
  await wait(400);
  expect(await store.places.take('dead', 'other', 1, false)).toBeUndefined();
  clearInterval(renewing);
  await gate.close();
});
it('keeps the turn of whoever asked first, for as long as they keep asking', async () => {
  const { places } = store;
  expect(await places.take('turns', 'running', 1, false)).toBe(1);
  expect(await places.take('turns', 'first', 1, false)).toBeUndefined();
  expect(await places.take('turns', 'second', 1, false)).toBeUndefined();
  await places.leave('running');
  expect(await places.take('turns', 'second', 1, false)).toBeUndefined();
  expect(await places.take('turns', 'first', 1, false)).toBe(1);
  await places.leave('first');
  expect(await places.take('turns', 'second', 1, false)).toBe(1);
});
it('counts alone when the database does not answer', async () => {
  const broken = { take: () => Promise.reject(new Error('down')), keep: () => Promise.reject(new Error('down')), leave: () => Promise.reject(new Error('down')) };
  const gate = new Gate({ places: broken });
  let running = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 6 }, () => gate.run(model('alone'), { kind: 'question' }, async () => {
    most = Math.max(most, ++running);
    await wait(10);
    running--;
  })));
  expect(most).toBe(2);
  await gate.close();
});
