import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { fill } from '../src/engine-fill.ts';

const root = join(import.meta.dirname, '../../..');

/**
 * What the engine of Vega OS 2.0 lacks, as it said itself on the virtual device, and how its use looks. The `query` of
 * `policy.ts` is no iterator: its keys are a list.
 */
const MISSING: Record<string, RegExp> = {
  TextDecoder: /\bTextDecoder\b/, structuredClone: /\bstructuredClone\(/, ReadableStream: /\bReadableStream\b/, DOMException: /\bDOMException\b/,
  Event: /\bnew (?:Custom)?Event\(|\bEventTarget\b/, Iterator: /\bIterator\.|(?<!\bquery)\.(?:values|keys|entries)\(\)\.(?:map|filter|toArray|some|every|find|reduce|flatMap|take|drop|forEach)\(/,
  toSorted: /\.toSorted\(/, toReversed: /\.toReversed\(/, toSpliced: /\.toSpliced\(/, 'Array.with': /\.with\(/, 'Array.fromAsync': /\bArray\.fromAsync\b/, groupBy: /\b(?:Map|Object)\.groupBy\b/,
  'AbortSignal.any': /\bAbortSignal\.any\b/, 'AbortSignal.timeout': /\bAbortSignal\.timeout\b/, 'AbortSignal.abort': /\bAbortSignal\.abort\b/, throwIfAborted: /\bthrowIfAborted\b/,
  withResolvers: /\bPromise\.withResolvers\b/, 'URL.parse': /\bURL\.(?:canParse|parse)\b/, 'RegExp.escape': /\bRegExp\.escape\b/,
  randomUUID: /\bcrypto\.randomUUID\b/, crypto: /\bcrypto\.(?!randomUUID\b)/,
};
const SUPPLIED = ['toSorted', 'toReversed', 'toSpliced', 'AbortSignal.any', 'AbortSignal.timeout', 'randomUUID'];

/** Every file of this repository that is built into the app. Types are not. */
function built(): string[] {
  const seen = new Set([join(root, 'apps/vega/src/App.tsx')]);
  for (const file of seen) {
    const code = readFileSync(file, 'utf8');
    for (const [, what, from = ''] of code.matchAll(/(?:^|\n)(?:import|export) ([^;]*?from )?'([^']+)'/g)) {
      if (what?.startsWith('type ')) continue;
      const [, name, path = '.'] = /^@jellymind\/([^/]+)(?:\/(.+))?$/.exec(from) ?? [];
      let next: string | undefined;
      if (from.startsWith('.')) next = join(dirname(file), from);
      else if (name) {
        const { exports } = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8')) as { exports: Record<string, string> };
        next = join(root, 'packages', name, exports[path === '.' ? '.' : `./${path}`] ?? 'none');
      }
      if (!next || next.endsWith('.json')) continue;
      expect(existsSync(next), `${from} in ${file}`).toBe(true);
      seen.add(next);
    }
  }
  return [...seen];
}

describe('what the engine of Vega lacks', () => {
  it('is supplied wherever the app and the shared packages use it', () => {
    const files = built();
    expect(files.length).toBeGreaterThan(40);
    const unmet = files.flatMap((f) => {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, '');
      return Object.entries(MISSING).filter(([name, use]) => !SUPPLIED.includes(name) && use.test(code)).map(([name]) => `${relative(root, f)}: ${name}`);
    });
    expect(unmet, 'add a replacement to src/engine-fill.ts, and its name to SUPPLIED here').toEqual([]);
  });
  it('is not needed from Node either', () => {
    for (const f of built()) expect(readFileSync(f, 'utf8'), f).not.toMatch(/from 'node:/);
  });
});

describe('the replacements', () => {
  /** Lists, signals and requests as Vega has them. */
  const engine = (fetched: { url: string } = { url: '' }) => {
    const g = createContext({ AbortController, setTimeout, Request, asked: [] as unknown[] });
    runInContext('for (const m of ["toSorted", "toReversed", "toSpliced"]) delete Array.prototype[m]', g);
    return Object.assign(g, { Array: runInContext('Array', g) as ArrayConstructor, AbortSignal: {} as typeof AbortSignal, fetch: (async () => fetched) as unknown as typeof fetch }) as unknown as typeof globalThis;
  };
  it('sort, turn and splice without changing the list', () => {
    const g = engine();
    fill(g);
    const list = g.Array.of(3, 1, 2);
    expect(list.toSorted()).toEqual([1, 2, 3]);
    expect(list.toSorted((a, b) => b - a)).toEqual([3, 2, 1]);
    expect(list.toReversed()).toEqual([2, 1, 3]);
    expect(list.toSpliced(1, 1, 7, 8)).toEqual([3, 7, 8, 2]);
    expect([...list]).toEqual([3, 1, 2]);
    // Nothing new turns up in a loop over a list.
    expect(Object.keys(g.Array.prototype)).toEqual([]);
  });
  it('stop after a time, or with the first of several signals', async () => {
    const g = engine();
    fill(g);
    const slow = g.AbortSignal.timeout(20);
    expect(slow.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 40));
    expect(slow.aborted).toBe(true);
    const [a, b] = [new AbortController(), new AbortController()];
    const any = g.AbortSignal.any([a.signal, b.signal]);
    expect(any.aborted).toBe(false);
    b.abort();
    expect(any.aborted).toBe(true);
    expect(g.AbortSignal.any([a.signal, b.signal]).aborted).toBe(true);
  });
  it('take no answer from somewhere else for a request that may not be sent on', async () => {
    const g = engine({ url: 'http://elsewhere/' });
    fill(g);
    await expect(g.fetch('http://here/', { redirect: 'error' })).rejects.toThrow('elsewhere');
    await expect(g.fetch('http://here/')).resolves.toBeTruthy();
    const same = engine({ url: 'http://here/' });
    fill(same);
    await expect(same.fetch('http://here/', { redirect: 'error' })).resolves.toBeTruthy();
  });
  it('name things, and leave alone what is there', () => {
    const g = engine();
    fill(g);
    const [a, b] = [g.crypto.randomUUID(), g.crypto.randomUUID()];
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
    const own = () => 'own';
    const full = Object.assign(engine(), { crypto: { randomUUID: own } });
    fill(full);
    expect(full.crypto.randomUUID).toBe(own);
  });
});
