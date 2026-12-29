import { isIP } from 'node:net';
import { AiError } from './provider.ts';

/** What an answer said besides the answer. */
export interface Answer {
  /** How many the model wrote. */
  tokens?: number | undefined;
  /** The server wants nothing more for this long. */
  pauseMs?: number | undefined;
}
export type Seen = (answer: Answer) => void;

/** One model on one machine: whatever can be full. */
export interface Resource {
  /** Tells it from others, in the database too. Holds no address. */
  key: string;
  /** Shown to viewers. */
  name: string;
  job: 'llm' | 'embeddings' | 'speech' | 'built-in';
  /** On this machine, on another of the owner's, or a service. */
  at: 'here' | 'own' | 'hosted';
  /** From the settings. Nothing changes it. */
  set?: number | undefined;
  /** Asks something short and fixed, never about the library, and says how much was written. */
  probe?(n: number, signal: AbortSignal): Promise<Answer>;
  /** What the server offers now. */
  models?(): Promise<string[]>;
}

/** The embeddings and speech models that ship with JellyMind. They use the same processor, so they share its places. */
export const BUILT_IN_MODELS: Resource = { key: 'built-in', name: 'built-in models', job: 'built-in', at: 'here' };

export interface Machine { cores: number; /** Bytes of memory. */ free: number }
const GIB = 1024 ** 3;
/** One processor is left to the rest of the machine, unless there is only one. */
export const threadsFor = (cores: number): number => Math.max(1, Math.min(4, cores - 1));
/**
 * How many built-in models may work at once: one for every four processors, after leaving one free. So it is
 * one at a time up to eight. Each more than the first also needs a free GiB of memory.
 */
export const placesFor = ({ cores, free }: Machine): number => Math.max(1, Math.min(4, Math.floor((cores - 1) / 4), 1 + Math.floor(free / GIB)));

/** Whether an address can only be on the owner's own network. A name with dots is taken as a service, wherever it leads. */
export function isPrivate(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (isIP(host) === 4) return privateV4(host.split('.').map(Number));
  if (isIP(host) === 6) {
    // The URL parser writes an IPv4 address inside an IPv6 one as two groups.
    const inside = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(host);
    if (inside) return privateV4([inside[1], inside[2]].flatMap((g) => [parseInt(g ?? '', 16) >> 8, parseInt(g ?? '', 16) & 255]));
    return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  }
  return !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost');
}
const privateV4 = ([a = 0, b = 0]: number[]) =>
  a === 127 || a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);

/** The server is there, and wants no more for now. */
export const refused = (e: unknown): boolean => e instanceof AiError && (e.status === 429 || e.status === 503);
export const timedOut = (e: unknown): boolean => (e instanceof AiError && e.timedOut) || (e as Error | undefined)?.name === 'TimeoutError';
export const isBusy = (e: unknown): boolean => e instanceof AiError && e.kind === 'busy';

/** "6m0s", "20ms", or seconds; a large number is a moment, in seconds since 1970. */
function lengthOf(text: string | null, now: number): number | undefined {
  if (!text?.trim()) return undefined;
  const n = Number(text);
  if (Number.isFinite(n)) return Math.max(0, n > 1e9 ? n * 1000 - now : n * 1000);
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
  if (parts.length && parts.map((p) => p[0]).join('') === text.trim()) {
    return parts.reduce((sum, [, size, unit]) => sum + Number(size) * ({ h: 3_600_000, m: 60_000, s: 1000, ms: 1 }[unit as 'h' | 'm' | 's' | 'ms']), 0);
  }
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
/** How long a server asks to be left alone. Undefined when it does not say. */
export function pauseIn(headers: Headers, refusing: boolean, now = Date.now()): number | undefined {
  const waits: (number | undefined)[] = [];
  if (refusing) waits.push(lengthOf(headers.get('retry-after'), now));
  for (const part of ['', '-requests', '-tokens']) {
    const left = headers.get(`x-ratelimit-remaining${part}`);
    if (left !== null && Number(left) <= 0) waits.push(lengthOf(headers.get(`x-ratelimit-reset${part}`), now));
  }
  const known = waits.filter((w) => w !== undefined);
  return known.length ? Math.max(...known) : undefined;
}
