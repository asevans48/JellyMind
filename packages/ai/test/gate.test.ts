import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError, BUILT_IN_MODELS, Gate, Pace, type GateOptions, type Kind, type Machine, type Resource } from '../src/index.ts';

const model = (more: Partial<Resource> = {}): Resource => ({ key: 'm', name: 'm', job: 'llm', at: 'own', set: 2, ...more });
const tick = () => vi.advanceTimersByTimeAsync(0);

/** Work that ends when told to, and a record of what is running. */
function bench(options: GateOptions = {}, resource = model()) {
  const gate = new Gate(options);
  const started: string[] = [];
  const failed: string[] = [];
  const end = new Map<string, { ok(): void; no(e: unknown): void }>();
  const ask = (name: string, kind: Kind = 'question', viewer = name[0] ?? '', signal?: AbortSignal, on = resource) => {
    const done = gate.run(on, { kind, viewer, signal }, () => new Promise<string>((ok, no) => {
      started.push(name);
      end.set(name, { ok: () => ok(name), no });
    }));
    done.catch((e: unknown) => failed.push(`${name}: ${(e as AiError).kind ?? (e as Error).name}`));
    return done;
  };
  return { gate, started, failed, end, ask, finish: async (name: string) => {
    end.get(name)?.ok();
    await tick();
  } };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('whose turn it is', () => {
  it('never runs more than the limit', async () => {
    const gate = new Gate();
    let running = 0;
    let most = 0;
    const jobs = Array.from({ length: 40 }, (_, i) => gate.run(model({ set: 3 }), { kind: i % 3 ? 'question' : 'genres', viewer: `v${i % 5}` }, async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 10 + (i % 4)));
      running--;
      if (i % 7 === 0) throw new Error('broken');
    }));
    const all = Promise.allSettled(jobs);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await all).filter((r) => r.status === 'rejected')).toHaveLength(6);
    expect(most).toBe(3);
    expect(gate.status()).toMatchObject([{ limit: 3, how: 'set', running: 0, waiting: 0 }]);
  });
  it('finishes what is running when it has to hurry, and lets nobody wait for another machine', async () => {
    const b = bench();
    const here = { ...BUILT_IN_MODELS };
    for (const name of ['a', 'b', 'c']) void b.ask(name);
    for (const name of ['d', 'e', 'f', 'g', 'h']) void b.ask(name, 'query', name, undefined, here);
    await tick();
    const waiting = () => b.gate.status().find((q) => q.job === 'built-in')?.waiting;
    const before = waiting();
    b.gate.hurry();
    void b.ask('i');
    await tick();
    expect(b.failed).toEqual(['c: busy', 'i: busy']);
    // These take a moment, and the search is better with them.
    expect(waiting()).toBe(before);
    await b.finish('a');
    void b.ask('j');
    await tick();
    expect(b.started).toContain('j');
  });
  it('puts viewers before background work, which leaves a place free', async () => {
    const b = bench();
    void b.ask('background 1', 'genres');
    void b.ask('background 2', 'genres');
    await tick();
    expect(b.started).toEqual(['background 1']);
    void b.ask('a');
    void b.ask('b');
    await tick();
    expect(b.started).toEqual(['background 1', 'a']);
    await b.finish('background 1');
    expect(b.started).toEqual(['background 1', 'a', 'b']);
    await b.finish('a');
    expect(b.started).toHaveLength(3);
    await b.finish('b');
    expect(b.started.at(-1)).toBe('background 2');
  });
  it('lets background work run where there is only one place', async () => {
    const b = bench({}, model({ set: 1 }));
    void b.ask('background', 'theme');
    void b.ask('a');
    await tick();
    expect(b.started).toEqual(['background']);
    await b.finish('background');
    expect(b.started).toEqual(['background', 'a']);
  });
  it('gives viewers turns, however much one of them asks', async () => {
    const b = bench({}, model({ set: 1 }));
    for (const name of ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'c1']) void b.ask(name);
    for (let i = 0; i < 7; i++) {
      await tick();
      await b.finish(b.started.at(-1) ?? '');
    }
    expect(b.started).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'a3', 'a4']);
  });
  it('does not let somebody who asks again at once overtake', async () => {
    const b = bench({}, model({ set: 1 }));
    for (const name of ['a1', 'b1', 'b2']) void b.ask(name);
    await tick();
    await b.finish('a1');
    void b.ask('a2');
    await b.finish('b1');
    void b.ask('a3');
    await b.finish('a2');
    expect(b.started).toEqual(['a1', 'b1', 'a2', 'b2']);
  });
});

describe('waiting', () => {
  it('has an end, and leaves nothing behind', async () => {
    const b = bench({ waits: { question: 500 } }, model({ set: 1 }));
    void b.ask('a');
    void b.ask('b');
    await vi.advanceTimersByTimeAsync(499);
    expect(b.gate.status()[0]).toMatchObject({ running: 1, waiting: 1 });
    await vi.advanceTimersByTimeAsync(1);
    expect(b.failed).toEqual(['b: busy']);
    expect(b.gate.status()[0]).toMatchObject({ running: 1, waiting: 0 });
    await b.finish('a');
    expect(b.started).toEqual(['a']);
  });
  it('ends at once when the request is called off', async () => {
    const b = bench({}, model({ set: 1 }));
    const stop = new AbortController();
    void b.ask('a');
    void b.ask('b', 'question', 'b', stop.signal);
    void b.ask('c');
    stop.abort();
    await tick();
    expect(b.failed).toEqual(['b: AbortError']);
    await b.finish('a');
    expect(b.started).toEqual(['a', 'c']);
  });
  it('keeps the place of work that was called off until it has stopped', async () => {
    const b = bench({}, model({ set: 1 }));
    const stop = new AbortController();
    void b.ask('a', 'question', 'a', stop.signal);
    void b.ask('b');
    await tick();
    stop.abort();
    await tick();
    expect(b.failed).toEqual(['a: AbortError']);
    expect(b.started).toEqual(['a']);
    b.end.get('a')?.no(new Error('stopped'));
    await tick();
    expect(b.started).toEqual(['a', 'b']);
  });
  it('ends when JellyMind closes', async () => {
    const b = bench({}, model({ set: 1 }));
    for (const name of ['a', 'b', 'c']) void b.ask(name);
    await b.gate.close();
    await tick();
    expect(b.failed).toEqual(['b: busy', 'c: busy']);
    await b.finish('a');
    expect(b.started).toEqual(['a']);
  });
});

describe('a server that asks for a pause', () => {
  const refusal = (retryMs?: number) => new AiError('http', 'no', 429, { retryMs });
  it('gets one, and then the rest', async () => {
    const b = bench({}, model({ set: 1 }));
    void b.ask('a');
    void b.ask('b');
    await tick();
    b.end.get('a')?.no(refusal(3000));
    await vi.advanceTimersByTimeAsync(2999);
    expect(b.started).toEqual(['a']);
    expect(b.gate.status()[0]?.pausedUntil).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(b.started).toEqual(['a', 'b']);
  });
  it('fails a viewer at once when the pause is longer than the wait, and lets background work wait', async () => {
    const b = bench({}, model({ set: 1 }));
    void b.ask('a');
    void b.ask('b');
    void b.ask('background', 'genres');
    await tick();
    b.end.get('a')?.no(refusal(60_000));
    await tick();
    void b.ask('c');
    await tick();
    expect(b.failed.toSorted()).toEqual(['a: http', 'b: busy', 'c: busy']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(b.started).toEqual(['a', 'background']);
  });
  it('is left alone for longer each time when it does not say how long', async () => {
    const b = bench({}, model({ set: 1 }));
    const from = Date.now();
    const at: number[] = [];
    for (let i = 0; i < 4; i++) {
      void b.gate.run(model({ set: 1 }), { kind: 'genres' }, async () => {
        at.push((Date.now() - from) / 1000);
        throw refusal();
      }).catch(() => {});
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(at.map(Math.round)).toEqual([0, 1, 3, 7]);
  });
  it('can ask for it with an answer too', async () => {
    const b = bench({}, model({ set: 1 }));
    await b.gate.run(model({ set: 1 }), { kind: 'question' }, async (seen) => seen({ pauseMs: 2000 }));
    void b.ask('a');
    await vi.advanceTimersByTimeAsync(1999);
    expect(b.started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(b.started).toEqual(['a']);
  });
});

describe('the built-in models', () => {
  const machine = (cores: number, gib: number) => (): Machine => ({ cores, free: gib * 1024 ** 3 });
  it('work one at a time on a small machine, embeddings and speech together', async () => {
    const b = bench({ machine: machine(4, 8) }, BUILT_IN_MODELS);
    void b.ask('text 1', 'documents');
    void b.ask('text 2', 'documents');
    void b.ask('speech', 'speech');
    void b.ask('query', 'query');
    await tick();
    expect(b.started).toEqual(['text 1']);
    expect(b.gate.status()).toMatchObject([{ name: 'built-in models', limit: 1, how: 'machine', running: 1, waiting: 3 }]);
    for (const name of ['text 1', 'speech', 'query']) await b.finish(name);
    expect(b.started).toEqual(['text 1', 'speech', 'query', 'text 2']);
  });
  it('keep background work back while a viewer needs them, even where there is room', async () => {
    const b = bench({ machine: machine(16, 32) }, BUILT_IN_MODELS);
    void b.ask('query', 'query');
    void b.ask('text', 'documents');
    await tick();
    expect(b.started).toEqual(['query']);
    await b.finish('query');
    expect(b.started).toEqual(['query', 'text']);
  });
  it('do not start a second time when memory runs low', async () => {
    let free = 8;
    const b = bench({ machine: () => machine(16, free)() }, BUILT_IN_MODELS);
    void b.ask('a', 'query');
    void b.ask('b', 'query');
    await tick();
    expect(b.started).toEqual(['a', 'b']);
    free = 0.5;
    void b.ask('c', 'query');
    await b.finish('a');
    expect(b.started).toEqual(['a', 'b']);
    await b.finish('b');
    expect(b.started).toEqual(['a', 'b', 'c']);
  });
});

describe('following the answers', () => {
  const MIN = 60_000;
  /** A server that works on `takes` at once. The rest wait inside it, so everybody's answer takes longer. */
  function follow(pace: Pace, takes: () => number, from: number, minutes: number, unit = 1000) {
    const limits = new Set<number>();
    const changes: number[] = [];
    let now = from;
    for (; now < from + minutes * MIN; now += 5000) {
      const running = pace.limit;
      const wobble = 1 + 0.1 * Math.sin(now / 7777);
      pace.answered({ kind: 'question', running, ms: unit * Math.max(1, running / takes()) * wobble, wanted: true }, now);
      if (pace.limit !== running) changes.push(now);
      limits.add(pace.limit);
    }
    return { limits, changes, now };
  }
  it('finds places that were not known, and stops at the last useful one', () => {
    const pace = new Pace(2, 16, 0);
    const { now } = follow(pace, () => 4, 0, 60);
    expect(pace.limit).toBeGreaterThanOrEqual(4);
    // From here on it only tries a fifth now and then.
    const later = follow(pace, () => 4, now, 24 * 60);
    expect([...later.limits].toSorted()).toEqual([4, 5]);
    expect(later.changes.length).toBeLessThanOrEqual(52);
  });
  it('gives places up when answers become much slower, and gets them back', () => {
    const pace = new Pace(4, 16, 0);
    const { now } = follow(pace, () => 4, 0, 4);
    expect(pace.limit).toBe(4);
    const slow = follow(pace, () => 1, now, 5);
    expect(pace.limit).toBeLessThan(4);
    expect(pace.limit).toBeGreaterThanOrEqual(1);
    follow(pace, () => 4, slow.now, 12 * 60);
    expect(pace.limit).toBeGreaterThanOrEqual(4);
  });
  it('takes one place away for several refusals at once, and never the last', () => {
    const pace = new Pace(4, 16, 0);
    for (let i = 0; i < 4; i++) pace.tooMuch(1000 + i);
    expect(pace.limit).toBe(3);
    for (let i = 1; i < 10; i++) pace.tooMuch(1000 + i * 11_000);
    expect(pace.limit).toBe(1);
  });
  it('concludes nothing from an empty house, from different questions, or without anybody waiting', () => {
    const pace = new Pace(3, 16, 0);
    for (let i = 0; i < 100; i++) {
      pace.answered({ kind: 'question', running: 2, ms: 100 * i, wanted: true }, i * MIN);
      pace.answered({ kind: 'question', running: 3, ms: 1000, wanted: false }, i * MIN);
      pace.answered({ kind: 'genres', running: 3, ms: 9000, wanted: false }, i * MIN);
      // Longer answers take longer, and are no slower.
      pace.answered({ kind: 'theme', running: 3, ms: 100 * (1 + (i % 50)), tokens: 1 + (i % 50), wanted: false }, i * MIN);
    }
    expect(pace.limit).toBe(3);
  });
  it('stays with a limit from the settings', async () => {
    const gate = new Gate();
    for (let i = 0; i < 5; i++) {
      await gate.run(model({ set: 3 }), { kind: 'question' }, () => Promise.reject(new AiError('network', 'slow', undefined, { timedOut: true }))).catch(() => {});
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(gate.status()[0]).toMatchObject({ limit: 3, how: 'set' });
    const other = model({ key: 'n', set: undefined, at: 'hosted' });
    await gate.run(other, { kind: 'question' }, () => Promise.reject(new AiError('network', 'slow', undefined, { timedOut: true }))).catch(() => {});
    expect(gate.status()[1]).toMatchObject({ limit: 3, how: 'measured' });
  });
});
