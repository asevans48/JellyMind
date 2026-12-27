/** Reads a job without a language model. No imports that need one, so the window can use it too. */
import type { ListKind, SortBy, Step } from './types.ts';

const START = 'create|make|build|start|put together|set up|add|put|include|remove|take|drop|delete|get rid of|rename|call|name|sort|order|arrange|shuffle|fill|keep|update|refresh';
/** Where one job ends and the next begins. */
const NEXT = new RegExp(`\\s*(?:;|\\.\\s|,?\\s+(?:and then|then|and)\\s|,\\s)\\s*(?=(?:${START})\\s)`, 'i');
const POLITE = /^(?:(?:hey|ok|okay|please|now|also|then|can you|could you|would you|will you|i want you to|i want to|i would like to|i['’]d like to|i['’]d like you to|let['’]?s|go ahead and)[,\s]+)+/i;
const IT = /^(?:it|that|this|that one|this one|them|there|(?:that|this|the) (?:play ?list|collection|list))$/i;

const unquote = (s: string) => s.trim().replace(/^["“”']+|["“”']+$/g, '').trim();
const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
/** A name for a list nobody named. */
const nameFor = (find: string) =>
  capital(find.replace(/^(?:(?:all|some|every|any|the|my|our|of|\d+)\s+)+/i, '').trim()).slice(0, 60).trim();

function sortBy(words: string): SortBy | undefined {
  const w = words.toLowerCase();
  if (/random|shuffle/.test(w)) return 'random';
  if (/oldest|chronolog|release order|earliest/.test(w)) return 'oldest';
  if (/newest|latest|recent|year|release|date/.test(w)) return 'newest';
  if (/rating|rated|best|score/.test(w)) return 'rating';
  if (/title|name|alphabet|a ?(?:to|-) ?z/.test(w)) return 'title';
  if (/longest/.test(w)) return 'longest';
  if (/short|length|runtime|running time|duration/.test(w)) return 'shortest';
  return undefined;
}

/** Splits "X to Y" where Y is a list that exists, or else at the last such word. */
function split(text: string, words: string, known: (name: string) => boolean): [string, string] | undefined {
  const at = [...text.matchAll(new RegExp(`\\s+(?:${words})\\s+`, 'gi'))].map((m): [string, string] => [text.slice(0, m.index), text.slice(m.index + m[0].length)]);
  return at.find(([, name]) => IT.test(name.trim()) || known(name)) ?? at.at(-1);
}

function readOne(text: string, known: (name: string) => boolean, last: boolean): Step | undefined {
  const on = (name: string) => (IT.test(name.trim()) ? {} : { list: unquote(name) });
  let m = /^(?:create|make|build|start|put together|set up)\s+(?:me\s+)?(?:(?:a|an|another|the|my)\s+)?(?:new\s+)?(.*?)\s*\b(play ?list|collection|list)\b\s*(.*)$/i.exec(text);
  if (m) {
    const [, before = '', word = '', rest = ''] = m;
    const kind: ListKind = /collection/i.test(word) ? 'collection' : 'playlist';
    const about = unquote(before);
    const named = /^(?:called|named|titled)\s+(?:(["“])(.+?)["”]|(.+?))(?:,?\s+(?:with|containing|using|full of|made (?:up )?of|and (?:fill it|add|put))\s+(.+))?$/i.exec(rest);
    if (named) {
      const title = unquote(named[2] ?? named[3] ?? '');
      const find = (named[4] ?? '').replace(/^with\s+/i, '').replace(/\s+(?:to|in|into|on) it$/i, '') || about;
      return title ? { do: 'create', kind, title, ...(find ? { find } : {}) } : undefined;
    }
    const described = /^(?:of|with|from|for|containing|using|featuring|about|full of|made (?:up )?of|out of)\s+(.+)$/i.exec(rest)?.[1];
    if (described) {
      const later = /^(.+?),?\s+(?:and\s+)?(?:called|named|titled|call it|name it)\s+(.+)$/i.exec(described);
      const find = unquote(later?.[1] ?? described);
      const title = later?.[2] ? unquote(later[2]) : about ? capital(about) : nameFor(find);
      return { do: 'create', kind, title, find };
    }
    return about && !rest ? { do: 'create', kind, title: nameFor(about), find: about } : undefined;
  }
  m = /^(?:rename)\s+(.+)$/i.exec(text);
  if (m) {
    const at = split(m[1] ?? '', 'to|as|into', () => false);
    // The new name may hold the same word, so the first place that leaves a known list wins.
    const parts = [...(m[1] ?? '').matchAll(/\s+(?:to|as)\s+/gi)].map((x): [string, string] => [(m?.[1] ?? '').slice(0, x.index), (m?.[1] ?? '').slice(x.index + x[0].length)]);
    const [from, to] = parts.find(([name]) => IT.test(name) || known(name)) ?? at ?? [];
    return from && to ? { do: 'rename', ...on(from), title: unquote(to) } : undefined;
  }
  m = /^(?:call|name)\s+(it|that|this|(?:the|that|this) (?:play ?list|collection|list))\s+(.+)$/i.exec(text);
  if (m) return { do: 'rename', title: unquote(m[2] ?? '') };
  m = /^shuffle\s+(.+)$/i.exec(text);
  if (m) return { do: 'sort', by: 'random', ...on(m[1] ?? '') };
  m = /^(?:sort|order|arrange)\s+(.+?)\s+(?:by|in order of|in|from|with|so)?\s*((?:the\s+)?(?:newest|oldest|latest|earliest|rating|best|highest|title|name|alphabet|year|release|date|short|long|length|runtime|running|duration|random|chronolog|a to z).*)$/i.exec(text);
  const by = m && sortBy(m[2] ?? '');
  if (m && by) return { do: 'sort', by, ...on(m[1] ?? '') };
  m = /^(fill|keep|update|refresh)\s+(.+?)\s+(?:(?:filled|updated|up to date|stocked|topped up)\s+)?(?:with|to)\s+(.+)$/i.exec(text);
  if (m) return { do: /fill/i.test(m[1] ?? '') ? 'add' : 'keep', ...on(m[2] ?? ''), find: unquote(m[3] ?? '') };
  m = /^(?:add|put|include)\s+(.+)$/i.exec(text);
  if (m) {
    const [find, name] = split(m[1] ?? '', 'to|into|in|on', known) ?? [];
    if (find && name) return { do: 'add', ...on(name), find: unquote(find) };
    return last ? { do: 'add', find: unquote(m[1] ?? '') } : undefined;
  }
  m = /^(remove|delete|get rid of|take|drop)\s+(.+)$/i.exec(text);
  if (m) {
    const [, verb = '', what = ''] = m;
    const [find, name] = split(what, 'from|off|out of', known) ?? [];
    if (find && name) return { do: 'remove', ...on(name), find: unquote(find) };
    if (/^(?:take|drop)$/i.test(verb)) return last ? { do: 'remove', find: unquote(what) } : undefined;
    if (IT.test(what) || known(what) || /\b(?:play ?list|collection)\b/i.test(what)) return { do: 'delete', ...on(what) };
    return last ? { do: 'remove', find: unquote(what) } : undefined;
  }
  return undefined;
}

/** The steps of a job, or undefined when any part of it is not understood. `last` is true when there is a list "it" can mean. */
export function readSteps(text: string, known: (name: string) => boolean, last = false): Step[] | undefined {
  const said = text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  const steps: Step[] = [];
  for (const part of said.split(NEXT)) {
    const step = readOne(part.replace(POLITE, '').trim(), known, last || steps.length > 0);
    if (!step) return undefined;
    steps.push(step);
  }
  return steps.length ? steps : undefined;
}

/** A job for the console, typed where a title to watch was expected. */
export const isJob = (text: string): boolean =>
  /^(?:create|make|build|start|put together|set up|rename|delete|sort|shuffle|add|remove|fill)\s.*\b(?:play ?list|collection)\b/i.test(text.trim().replace(POLITE, ''));

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'fifteen', 'twenty'];
const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 20];
/** "10 cosy comedies" is ten of them. */
export function takeCount(find: string): { find: string; count?: number } {
  const m = new RegExp(`^(?:the\\s+)?(?:(?:top|best|first)\\s+)?(\\d{1,2}|${WORDS.join('|')})\\s+(\\D.*)$`, 'i').exec(find);
  const count = m && (Number(m[1]) || VALUES[WORDS.indexOf((m[1] ?? '').toLowerCase())]);
  return count && m[2] ? { find: /\b(?:top|best)\b/i.test(find.slice(0, 12)) ? `best ${m[2]}` : m[2], count } : { find };
}
