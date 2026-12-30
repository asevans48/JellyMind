/**
 * The replacements themselves, apart from `engine.ts` so that Node can try them. React Native's own `URL` accepts any
 * text and its `URLSearchParams` loses values when listed, on which the check of each request to Jellyfin depends;
 * `engine.ts` replaces those two with a package that follows the standard.
 */
interface Engine {
  Array: { prototype: object };
  AbortController: new () => AbortController;
  AbortSignal: object;
  crypto?: object;
  fetch: typeof fetch;
}

/** Adds what is not there, and leaves alone what is. */
function add(to: object, name: string, value: unknown): void {
  if (!(name in to)) Object.defineProperty(to, name, { value, writable: true, configurable: true, enumerable: false });
}

/** Names things and is no secret, so ordinary chance will do. */
function randomUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r % 4) + 8).toString(16);
  });
}

export function fill(engine: object): void {
  const g = engine as Engine;
  const list = g.Array.prototype;
  add(list, 'toSorted', function (this: unknown[], compare?: (a: unknown, b: unknown) => number) {
    // oxlint-disable-next-line unicorn/no-array-sort -- this is what makes toSorted
    return [...this].sort(compare);
  });
  add(list, 'toReversed', function (this: unknown[]) {
    // oxlint-disable-next-line unicorn/no-array-reverse -- this is what makes toReversed
    return [...this].reverse();
  });
  add(list, 'toSpliced', function (this: unknown[], ...change: [number, number, ...unknown[]]) {
    const copy = [...this];
    copy.splice(...change);
    return copy;
  });

  // The signal of this engine keeps no reason, and what a request fails with is named AbortError either way.
  add(g.AbortSignal, 'timeout', (ms: number) => {
    const over = new g.AbortController();
    setTimeout(() => over.abort(), ms);
    return over.signal;
  });
  add(g.AbortSignal, 'any', (signals: Iterable<AbortSignal>) => {
    const over = new g.AbortController();
    const all = [...signals];
    const stop = () => {
      for (const s of all) s.removeEventListener('abort', stop);
      over.abort();
    };
    if (all.some((s) => s.aborted)) over.abort();
    else for (const s of all) s.addEventListener('abort', stop);
    return over.signal;
  });

  // Vega follows a redirect whatever it is told. It leaves the sign-in out when that leads to another server, and what
  // comes back from there is not taken for an answer here.
  const ask = g.fetch;
  g.fetch = async (input, init) => {
    const response = await ask(input, init);
    const asked = typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
    if (init?.redirect === 'error' && response.url && response.url !== asked) throw new TypeError('The server sent this request elsewhere');
    return response;
  };

  if (!g.crypto) Object.defineProperty(g, 'crypto', { value: {}, writable: true, configurable: true });
  add(g.crypto as object, 'randomUUID', randomUUID);
}
