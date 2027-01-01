import { EMPTY_PLAN } from '@jellymind/contracts';
import { RemoteIndex, type Ask } from '@jellymind/viewer';
import { expect, it } from 'vitest';

/** A server that takes its time: what it is asked ends only when it is given up. */
function slow() {
  const asked: { route: string; signal: AbortSignal | undefined }[] = [];
  const ask = ((_, route, __, signal) => {
    asked.push({ route, signal });
    return route === 'status' ? Promise.resolve({ items: 3, usable: true, llm: true }) : new Promise(() => {});
  }) as Ask;
  return { index: new RemoteIndex(ask), asked };
}

it('knows what the server can do once it was asked', async () => {
  const { index } = slow();
  expect([index.state, index.thinks]).toEqual([undefined, false]);
  await index.check();
  expect([index.state?.usable, index.thinks, index.during(new AbortController().signal).thinks]).toEqual([true, true, true]);
});
it('has the language model work on the last request only', () => {
  const { index, asked } = slow();
  void index.plan('one', []);
  void index.plan('two', []);
  expect(asked.map((a) => a.signal?.aborted)).toEqual([true, false]);
});
it('gives up everything that was asked for one search, and nothing else', () => {
  const { index, asked } = slow();
  const search = new AbortController();
  const mind = index.during(search.signal);
  void mind.read('tide', []);
  void mind.plan('tide', []);
  void mind.find(EMPTY_PLAN, {});
  void index.find(EMPTY_PLAN, {});
  search.abort();
  expect(asked.map((a) => a.signal?.aborted)).toEqual([true, true, true, undefined]);
});
it('fills in what an older server does not say of a plan', async () => {
  const { avoid: _, filters: { notGenres: __, notPeople: ___, ...filters }, ...rest } = EMPTY_PLAN;
  const older = { ...rest, filters };
  const index = new RemoteIndex((async (_method, route) => (route === 'read' ? { plan: older, sure: true } : older)) as Ask);
  expect(await index.read('tide', [])).toEqual({ plan: EMPTY_PLAN, sure: true });
  expect(await index.plan('tide', [])).toEqual(EMPTY_PLAN);
});
