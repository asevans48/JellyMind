import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Gate, isPrivate, measure, OpenAiCompatibleProvider, pauseIn, placesFor, threadsFor, type Resource } from '../src/index.ts';
import { StandIn, type StandInOptions } from './stand-in.ts';

/** These time a stand-in server over the network, and a busy machine can make one run come out wrong. */
const TIMED = { retry: 2 };
const open: { stop(): void }[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.stop();
});
const standIn = async (options: StandInOptions) => {
  const s = await new StandIn(options).start();
  open.push(s);
  return s;
};
const providerOf = (s: StandIn, more = {}) => new OpenAiCompatibleProvider({ baseUrl: s.url, llm: { model: 'large' }, ...more });
const large = (s: StandIn, more = {}) => providerOf(s, more).resource as Resource;
const memory = () => {
  const kept = new Map<string, string>();
  return { kept, getState: async (k: string) => kept.get(k), setState: async (k: string, v: string) => void kept.set(k, v) };
};
const limitOf = async (s: StandIn) => {
  const { probe } = large(s);
  return measure((n, signal) => (probe as NonNullable<typeof probe>)(n, signal), { signal: new AbortController().signal });
};

describe('measuring a server', TIMED, () => {
  it.each([[1, true], [2, true], [4, true], [32, true], [1, false], [4, false]])('finds that it takes %i at a time (tokens counted: %s)', async (takes, tokens) => {
    const s = await standIn({ takes, tokens });
    // Eight is as far as it asks.
    expect((await limitOf(s))?.limit).toBe(Math.min(8, takes));
    expect(s.asked.length).toBeLessThanOrEqual(20);
    expect(s.asked.every((b) => b.includes('Count from') && b.length < 200)).toBe(true);
  });
  it('stops where the server refuses', async () => {
    const s = await standIn({ takes: 2, retryAfter: '1' });
    expect(await limitOf(s)).toMatchObject({ limit: 2 });
    expect(s.asked.length).toBeLessThanOrEqual(8);
  });
  it('knows nothing when there is no answer, and ends when told to', async () => {
    const s = await standIn({ takes: 0, retryAfter: '1' });
    expect(await limitOf(s)).toBeUndefined();
    const stop = new AbortController();
    const running = measure(() => new Promise((_, no) => stop.signal.addEventListener('abort', () => no(stop.signal.reason))), { signal: stop.signal });
    stop.abort();
    await expect(running).rejects.toThrow('aborted');
  });
  it('comes to the numbers in the plan for a server like the owner\'s', async () => {
    const seconds: Record<number, number> = { 1: 1.1, 2: 1.7, 4: 2.4, 8: 4.7 };
    let now = 0;
    let waiting: (() => void)[] = [];
    const result = await measure(async () => {
      await new Promise<void>((r) => {
        if (waiting.push(r) === 1) setTimeout(() => {
          now += (seconds[waiting.length] ?? 0) * 1000;
          for (const go of waiting) go();
          waiting = [];
        });
      });
      return { tokens: 95 };
    }, { signal: new AbortController().signal, now: () => now });
    expect(result?.limit).toBe(4);
    expect(result?.steps.map((x) => x.atOnce)).toEqual([1, 2, 4, 8]);
  });
});

describe('the gate, with a server', TIMED, () => {
  const settle = (gate: Gate, limit: number) => vi.waitFor(() => expect(gate.status()[0]).toMatchObject({ limit, how: 'measured' }), { timeout: 5000 });
  it('measures once, and again only when the models change or a week has passed', async () => {
    const s = await standIn({ takes: 4 });
    const state = memory();
    let days = 0;
    const start = () => {
      const gate = new Gate({ state, now: () => Date.now() + days * 86_400_000 });
      gate.know([large(s)]);
      return gate;
    };
    const first = start();
    expect(first.status()[0]).toMatchObject({ limit: 2, how: 'assumed' });
    await settle(first, 4);
    await first.close();
    expect(JSON.stringify([...state.kept])).not.toContain('127.0.0.1');
    const asked = s.asked.length;
    const second = start();
    await settle(second, 4);
    await new Promise((r) => setTimeout(r, 100));
    await second.close();
    expect(s.asked).toHaveLength(asked);
    for (const change of [() => (s.models = ['large', 'larger']), () => (days = 8)]) {
      const before = s.asked.length;
      change();
      const again = start();
      await vi.waitFor(() => expect(s.asked.length).toBeGreaterThan(before + 10), { timeout: 5000 });
      await again.close();
      await new Promise((r) => setTimeout(r, 300));
    }
  });
  it('stops measuring for a viewer', async () => {
    const s = await standIn({ takes: 1, ms: 100 });
    const gate = new Gate({ state: memory() });
    gate.know([large(s)]);
    await vi.waitFor(() => expect(s.asked.length).toBeGreaterThan(0));
    const provider = providerOf(s);
    await gate.run(large(s), { kind: 'question' }, () => provider.chatJson({ system: '', user: 'hello', name: 'x', schema: z.object({}) }));
    const asked = s.asked.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(s.asked).toHaveLength(asked);
    expect(gate.status()[0]).toMatchObject({ limit: 2, how: 'assumed' });
    await gate.close();
  });
  it('holds background work back while it measures', async () => {
    const s = await standIn({ takes: 2 });
    const gate = new Gate({ state: memory() });
    gate.know([large(s)]);
    await vi.waitFor(() => expect(s.asked.length).toBeGreaterThan(0));
    let ran = false;
    const work = gate.run(large(s), { kind: 'genres' }, async () => void (ran = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(ran).toBe(false);
    await work;
    expect(gate.status()[0]).toMatchObject({ limit: 2, how: 'measured' });
    await gate.close();
  });
  it('does not measure a service, or a server with a limit in the settings', async () => {
    const s = await standIn({ takes: 4 });
    const gate = new Gate();
    gate.know([{ ...large(s), key: 'hosted', at: 'hosted' }, large(s, { maxParallel: 7 })]);
    await new Promise((r) => setTimeout(r, 100));
    expect(gate.status()).toMatchObject([{ limit: 4, how: 'assumed' }, { limit: 7, how: 'set' }]);
    expect(s.asked).toEqual([]);
    await gate.close();
  });
  it('keeps to `retry-after`', async () => {
    const s = await standIn({ takes: 0, retryAfter: '1' });
    const gate = new Gate();
    const provider = providerOf(s, { maxParallel: 2 });
    const ask = () => gate.run(provider.resource as Resource, { kind: 'question' }, (seen) => provider.chatJson({ system: '', user: 'u', name: 'x', schema: z.object({}), seen }));
    await expect(ask()).rejects.toMatchObject({ status: 429, retryMs: 1000 });
    s.options.takes = 1;
    const from = performance.now();
    await ask();
    expect(performance.now() - from).toBeGreaterThan(900);
    await gate.close();
  });
});

it('reads how long a server wants to be left alone', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const pause = (h: Record<string, string>, refusing = true) => pauseIn(new Headers(h), refusing, now);
  expect(pause({ 'retry-after': '7' })).toBe(7000);
  expect(pause({ 'retry-after': 'Thu, 01 Jan 2026 00:01:00 GMT' })).toBe(60_000);
  expect(pause({ 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '6m0.5s' }, false)).toBe(360_500);
  expect(pause({ 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '20ms' }, false)).toBe(20);
  expect(pause({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 5) })).toBe(5000);
  expect(pause({ 'x-ratelimit-remaining-requests': '3', 'x-ratelimit-reset-requests': '1m' })).toBeUndefined();
  expect(pause({ 'retry-after': 'soon' })).toBeUndefined();
  expect(pause({ 'retry-after': '7' }, false)).toBeUndefined();
});

it('tells the owner\'s own machines from services', () => {
  const own = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.9.9', '192.168.1.5', '169.254.7.7', '[::1]', '[fd12:3456::1]', '[fe80::1]', '[::ffff:192.168.1.5]', 'localhost', 'ai-box', 'ai-box.local', 'AI-Box.LOCAL.'];
  const hosted = ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.64.0.1', '[2001:db8::1]', '[::ffff:8.8.8.8]', 'api.example.com', 'local.example.com', '10.example.com'];
  expect(own.filter((h) => !isPrivate(`http://${h}:4000/v1`))).toEqual([]);
  expect(hosted.filter((h) => isPrivate(`https://${h}/v1`))).toEqual([]);
});

it('sizes the built-in models by the machine', () => {
  const places = (cores: number, gib = 32) => placesFor({ cores, free: gib * 1024 ** 3 });
  expect([1, 2, 4, 8, 9, 12, 16, 17, 64].map((c) => places(c))).toEqual([1, 1, 1, 1, 2, 2, 3, 4, 4]);
  // Little free memory means no second one, and still a first.
  expect([places(16, 0.1), places(16, 1.5), places(4, 0)]).toEqual([1, 2, 1]);
  expect([1, 2, 4, 5, 8, 32].map(threadsFor)).toEqual([1, 1, 3, 4, 4, 4]);
});
