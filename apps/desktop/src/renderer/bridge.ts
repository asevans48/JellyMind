import type { Api } from '../api.ts';

type Answer = { ok: unknown } | { problem: string };
type Raw = Record<string, (...args: unknown[]) => unknown>;
const raw = (globalThis as unknown as { jellymind: Raw }).jellymind;

/** Calls resolve or throw with a sentence that can be shown as it is. */
export const api = new Proxy({} as Api, {
  get: (_, name: string) =>
    name.startsWith('on')
      ? raw[name]
      : async (...args: unknown[]) => {
          const answer = (await raw[name]?.(...args)) as Answer;
          if ('problem' in answer) throw new Error(answer.problem);
          return answer.ok;
        },
});
export const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
