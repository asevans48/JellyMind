/** Reads a job without a language model. No imports that need one, so the window can use it too. */
import { hasRules, readWish } from '@jellymind/app-logic';
import type { ChannelStep, Job, ListKind, SortBy, Step } from './types.ts';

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

const LISTS = /\b(?:play ?list|collection)s?\b/i;
const CHANNEL = /^(create|make|build|start|put together|set up|give|get|i want|i need|i(?:['’]d| would) like|can i have|could i have)\s+(?:me\s+|us\s+)?(?:(a|an|another|one|the|my|our)\s+)?(new\s+)?(.*?)\s*\b((?:tv|television)\s+)?(channel|station)\b\s*(.*)$/i;
/** Words that lead to what is on a channel. After the first group the words are surely titles, unless none has that name. */
const FROM = 'like|similar to|based on|(?:starting |made )?from|starting with';
const WITH = 'with|containing|using|featuring|full of|(?:made (?:up )?|out )?of|and (?:fill it with|add|put)';
const FOR = 'for|about|playing|showing|(?:that|which) (?:only )?(?:plays?|shows?|has)';
const CALLED = 'called|named|titled';
/** A sentence about something else that has a channel in it: "make a film about a tv channel". */
const ELSE = /\b(?:list|about|on|in|at|for|to|with|from|of|like|called|named|that|where)\b/i;
/** Every word of it is a rule. */
const pure = (text: string) => {
  const { rules, unwatched, left, notes } = readWish(text);
  return !left && !notes.length && (hasRules(rules) || unwatched === true);
};

/** What was said before and after "channel", when the text asks to make one. */
function channelIn(text: string): { before: string; rest: string } | undefined {
  // Whatever names a playlist or collection is about that.
  if (LISTS.test(text)) return undefined;
  const m = CHANNEL.exec(text.replace(/[,\s]+(?:please|thanks|thank you)$/i, ''));
  if (!m) return undefined;
  const [, verb = '', article = '', fresh, before = '', tv, word = '', rest = ''] = m;
  // "Start the comedy channel" is about one that is there.
  if (/^(?:the|my|our)$/i.test(article) && !/^(?:create|make|build|put together|set up)$/i.test(verb)) return undefined;
  if (before && (ELSE.test(before) || (((!article && !fresh) || (/station/i.test(word) && !tv)) && !pure(before)))) return undefined;
  if (rest && !new RegExp(`^,?\\s*(?:${CALLED}|${FROM}|${WITH}|${FOR})\\s`, 'i').test(rest)) return undefined;
  return { before: unquote(before), rest: rest.replace(/^,\s*/, '') };
}

/** Undefined also when nothing was said about the channel but that it should be there. */
function readChannel(text: string): ChannelStep | undefined {
  const said = channelIn(text);
  if (!said) return undefined;
  const { before, rest } = said;
  let title: string | undefined;
  let content = rest;
  const quoted = new RegExp(`^(?:${CALLED})\\s+["“](.+?)["”],?\\s*(.*)$`, 'i').exec(rest);
  if (quoted) [title, content] = [quoted[1], quoted[2] ?? ''];
  else if (new RegExp(`^(?:${CALLED})\\s`, 'i').test(rest)) {
    const name = rest.replace(/^\S+\s+/, '');
    // "Tales from the Dark with horror movies" is called "Tales from the Dark".
    const at = ['with|containing|using|featuring|full of|starting (?:from|with)|based on|made (?:up )?of|and (?:fill it with|add|put)|playing|showing', 'from|like|similar to']
      .map((links) => new RegExp(`^(.+?),?\\s+((?:${links})\\s+.+)$`, 'i').exec(name)).find(Boolean);
    [title, content] = at ? [at[1], at[2] ?? ''] : [name, ''];
  }
  const led = new RegExp(`^(${FROM}|${WITH}|${FOR})\\s+(.+)$`, 'i').exec(content);
  let what = led?.[2] ?? '';
  const later = title === undefined && new RegExp(`^(.+?),?\\s+(?:and\\s+)?(?:${CALLED}|call it|name it)\\s+(.+)$`, 'i').exec(what);
  if (later) [what, title] = [later[1] ?? '', later[2]];
  const name = title && unquote(title);
  const step: ChannelStep = { do: 'channel', ...(name ? { title: name } : {}) };
  const only = /^(?:only|just)\s+(.+)$/i.exec(what)?.[1];
  if (only && !pure(what)) [what, step.alike] = [only, false];
  what = unquote(what);
  // "A comedy channel from the 90s" is about both. "A Halloween channel with horror movies" is a name and what is on it.
  const together = before !== '' && what !== '' && pure(before) && pure(what);
  if (what && !together && new RegExp(`^(?:${FROM})$`, 'i').test(led?.[1] ?? '')) return { ...step, ...(name || !before ? {} : { title: capital(before) }), like: what };
  const both = together ? `${before} ${what}` : what || before;
  if (!both) return name ? step : undefined;
  if (!name && before && what) step.title = capital(before);
  if (!pure(both)) return { ...step, find: both };
  const { rules, unwatched } = readWish(both);
  return { ...step, title: step.title ?? nameFor(both), rules, ...(unwatched ? { unwatched } : {}) };
}

/** The steps of a job, or undefined when any part of it is not understood. `last` is true when there is a list "it" can mean. */
export function readSteps(text: string, known: (name: string) => boolean, last = false): Job[] | undefined {
  const said = text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '');
  const steps: Job[] = [];
  for (const part of said.split(NEXT)) {
    const words = part.replace(POLITE, '').trim();
    const before = steps.at(-1);
    const name = before?.do === 'channel' && /^(?:call|name)\s+(?:it|that|this|(?:the|that|this) channel)\s+(.+)$/i.exec(words)?.[1];
    if (name) {
      before.title = unquote(name);
      continue;
    }
    const step = readChannel(words) ?? readOne(words, known, last || steps.some((s) => s.do !== 'channel'));
    if (!step) {
      // The name of a title may begin like a job: "with The Office, Keep Breathing and The Middle".
      const whole = readChannel(said.replace(POLITE, '').trim());
      return whole && [whole];
    }
    steps.push(step);
  }
  return steps.length ? steps : undefined;
}

/** Asks to make a channel, whether or not the rest is understood. */
export const makesChannel = (text: string): boolean => channelIn(text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '').replace(POLITE, '')) !== undefined;

/** A job for the console, typed where a title to watch was expected. */
export const isJob = (text: string): boolean =>
  makesChannel(text) ||
  /^(?:create|make|build|start|put together|set up|rename|delete|sort|shuffle|add|remove|fill)\s.*\b(?:play ?list|collection)\b/i.test(text.trim().replace(POLITE, ''));

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'fifteen', 'twenty'];
const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 20];
/** "10 cosy comedies" is ten of them. */
export function takeCount(find: string): { find: string; count?: number } {
  const m = new RegExp(`^(?:the\\s+)?(?:(?:top|best|first)\\s+)?(\\d{1,2}|${WORDS.join('|')})\\s+(\\D.*)$`, 'i').exec(find);
  const count = m && (Number(m[1]) || VALUES[WORDS.indexOf((m[1] ?? '').toLowerCase())]);
  return count && m[2] ? { find: /\b(?:top|best)\b/i.test(find.slice(0, 12)) ? `best ${m[2]}` : m[2], count } : { find };
}
