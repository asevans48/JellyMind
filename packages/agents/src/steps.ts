/** Reads a job without a language model. No imports that need one, so the window can use it too. */
import { asSaid, hasRules, readWish, RUNTIMES, wishWithout } from '@jellymind/app-logic';
import { nameless } from './channel-names.ts';
import { isListStep, type ChannelEdit, type ChannelStep, type Job, type ListKind, type SortBy, type Step } from './types.ts';

const START = '(?:bring|let)(?= .+ back)|leave(?= .+ (?:off|out))|create|make|build|start|put together|set up|add|put|include|remove|take|drop|delete|get rid of|rename|call|name|sort|order|arrange|shuffle|fill|keep|update|refresh|change the name|i do(?:n[\'’]?t| not) want';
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
  const { rules, unwatched, notGenres, avoid, left, notes } = readWish(text);
  return !left && !notes.length && !avoid && (hasRules(rules) || unwatched === true || notGenres !== undefined);
};

/** Where "…, no animation" may begin. */
const BUT = /(?:\s*,\s*(?:but\s+)?|\s+but\s+|\s+)(?=(?:with\s+)?(?:no|not|nothing|without|except|excluding|minus|anything but|everything but|all but)\s)/gi;
type Spared = Pick<ChannelStep, 'notGenres' | 'avoid' | 'rules'>;
/**
 * Takes what a channel should do without off the words behind "channel": "a comedy channel, no animation, from the 90s".
 * Only what is plainly that. The rest may be a name or a title, and stays as it was said.
 */
function spare(text: string): { said: string; spared?: Spared } {
  for (const m of text.matchAll(BUT)) {
    const head = text.slice(0, m.index);
    const about = /\b(?:channel|station)\b(.*)$/i.exec(head)?.[1];
    if (about === undefined || (head.match(/["“”]/g)?.length ?? 0) % 2) continue;
    // "Called Life Without War", "like Anything But Horror". Behind a comma it is no part of a name.
    if (!m[0].trim() && new RegExp(`(?:^|\\s)(?:${CALLED}|${FROM})(?:\\s|$)`, 'i').test(about)) continue;
    const tail = text.slice(m.index + m[0].length).replace(/^with\s+/i, '');
    const less = wishWithout(tail);
    const after = less?.rest.replace(/^[ ,]+(?:and )?/, '') ?? '';
    if (!less?.sure || !(after === '' || new RegExp(`^(?:${CALLED}|${FROM}|${WITH}|${FOR})\\s`).test(after))) continue;
    const { notGenres, avoid, type, short } = less;
    return {
      said: `${head} ${asSaid(after, tail)}`.trim(),
      spared: {
        ...(notGenres.length ? { notGenres } : {}), ...(avoid.length ? { avoid } : {}),
        ...(type || short ? { rules: { ...(type ? { type } : {}), ...(short ? { runtimes: RUNTIMES.filter((r) => r <= 120) } : {}) } } : {}),
      },
    };
  }
  return { said: text };
}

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
  const { said: wanted, spared } = spare(text);
  const said = channelIn(wanted);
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
  const step: ChannelStep = { do: 'channel', ...(name ? { title: name } : {}), ...spared };
  const only = /^(?:only|just)\s+(.+)$/i.exec(what)?.[1];
  if (only && !pure(what)) [what, step.alike] = [only, false];
  what = unquote(what);
  // "A comedy channel from the 90s" is about both. "A Halloween channel with horror movies" is a name and what is on it.
  const together = before !== '' && what !== '' && pure(before) && pure(what);
  if (what && !together && new RegExp(`^(?:${FROM})$`, 'i').test(led?.[1] ?? '')) return { ...step, ...(name || !before ? {} : { title: capital(before) }), like: what };
  const both = together ? `${before} ${what}` : what || before;
  if (!both) return name || spared ? step : undefined;
  if (!name && before && what) step.title = capital(before);
  // A mood is no rule, so titles are looked for instead.
  if (!pure(both) || spared?.avoid) return { ...step, find: both };
  const { rules, unwatched, notGenres = [] } = readWish(both);
  const not = [...new Set([...notGenres, ...(spared?.notGenres ?? [])])];
  return { ...step, title: step.title ?? nameFor(both), rules: { ...spared?.rules, ...rules }, ...(unwatched ? { unwatched } : {}), ...(not.length ? { notGenres: not } : {}) };
}

/** What the reader has to know about channels. */
export interface KnownChannels {
  /** One has exactly this name, but for "the", "my" and "channel". */
  known(name: string): boolean;
  /** "It" is a channel. */
  last: boolean;
}
const NO_CHANNELS: KnownChannels = { known: () => false, last: false };
/** `IT` without the words for lists. */
const THIS = /^(?:it|that|this|that one|this one|them)$/i;
const OWN = /^(?:all|every|the|my|our|that|this)\s/i;
const EVERY = /^(?:(?:all|every one|each)(?: of)?\s+)?(?:(?:the|my|our)\s+)?(?:(?:tv|television)\s+)?(?:channels|stations)$|^every (?:one of (?:the|my|our) )?(?:channel|station)s?$/i;
/** "My comedy channel", "the channel called Comedy", "channel Comedy". */
const saysChannel = (name: string) => !LISTS.test(name) && !/^(?:an?|another)\s/i.test(name) &&
  /^(?:(?:all|every|of|the|my|our|that|this)\s+)*(?:(?:tv|television)\s+)?(?:channel|station)s?\b|\b(?:channel|station)s?$/i.test(name);

/**
 * A new name for a channel, or its end. It has to say channel or station. Words that are also the name of a list,
 * or that may be a title to take off the list worked on last, are left to the lists unless it is plain that a channel is meant.
 */
function readEdit(text: string, isList: (name: string) => boolean, onList: boolean, { known, last }: KnownChannels): ChannelEdit | undefined {
  const said = text.replace(/[,\s]+(?:please|thanks|thank you)$/i, '');
  const sure = (name: string) => saysChannel(name) && (known(name) || (OWN.test(name) && /\bchannels?\b/i.test(name)) || (!onList && !isList(name)));
  const named = (name: string, title: string): ChannelEdit => ({ do: 'renameChannel', ...(THIS.test(name) ? {} : { channel: unquote(name) }), ...(unquote(title) ? { title: unquote(title) } : {}) });
  /** Of all the places where the new name may begin, the one that leaves the name of a channel. */
  const rename = (all: [string, string][]): ChannelEdit | undefined => {
    const list = all.findIndex(([name]) => !saysChannel(name) && isList(name));
    const at = all.find(([name]) => saysChannel(name) && known(name)) ?? (list >= 0 ? all.slice(0, list) : all).find(([name]) => (last && THIS.test(name)) || sure(name));
    return at && named(...at);
  };
  const places = (words: string, between: RegExp) => [...words.matchAll(between)].map((x): [string, string] => [unquote(words.slice(0, x.index)), words.slice(x.index + x[0].length)]);

  let m = /^(?:rename|(?:change|set) the (?:name|title) of)\s+(.+?)(?:\s+(?:to|as|into))?$/i.exec(said);
  if (m) {
    const all = places(m[1] ?? '', /\s+(?:to|as|into)\s+/gi);
    return rename(all) ?? ((!all.length || known(m[1] ?? '')) && (sure(m[1] ?? '') || (last && THIS.test(m[1] ?? ''))) ? named(m[1] ?? '', '') : undefined);
  }
  m = /^change\s+(.+?)(?:['’]s?)?\s+(?:name|title)\s+to\s+(.+)$/i.exec(said);
  if (m) return rename([[m[1] ?? '', m[2] ?? '']]);
  m = /^(?:call|name)\s+(.+)$/i.exec(said);
  if (m) {
    const it = /^(?:it|them|(?:that|this)(?: one)?(?!\s+(?:(?:tv|television)\s+)?(?:channel|station)\b))\s+(.+)$/i.exec(m[1] ?? '');
    if (it) return last ? named('it', it[1] ?? '') : undefined;
    const all = places(m[1] ?? '', /\s+/g);
    // After the word itself, unless the name is known to be longer.
    return rename([...all.filter(([name]) => known(name)), ...all.filter(([name]) => /\b(?:channel|station)$/i.test(name))]);
  }
  m = /^(?:delete|remove|get rid of|drop|erase|scrap|cancel)\s+(.+)$/i.exec(said);
  const unwanted = /^(?:i|we) (?:(?:do not|don['’]?t) (?:want|need)|no longer (?:want|need))\s+(.+?)(?:\s+(?:any ?more|any longer|now))?$/i.exec(said);
  const what = unquote((m ?? unwanted)?.[1] ?? '');
  if (!what || (unwanted && !OWN.test(what) && !known(what) && !(last && THIS.test(what)))) return undefined;
  if (last && THIS.test(what)) return { do: 'deleteChannel' };
  if (EVERY.test(what)) return { do: 'deleteChannel', all: true };
  // "Low Tide from my comedy channel" is about a title.
  return sure(what) && (known(what) || !/\s(?:from|off|out of)\s/i.test(what)) ? { do: 'deleteChannel', channel: what } : undefined;
}
/** What comes before a title that should not play on a channel, or may again, and what stands between it and the channel. */
const TITLES: readonly { do: 'takeOffChannel' | 'putBackOnChannel'; said: RegExp; between: RegExp }[] = [
  { do: 'takeOffChannel', said: /^(?:take|remove|drop|delete|get rid of|pull|cut|leave|keep)\s+(.+)$/i, between: /\s+(?:off of|off|out of|from)\s+/gi },
  { do: 'takeOffChannel', said: /^(?:get|(?:i|we) want)\s+(.+)$/i, between: /\s+(?:off of|off|out of)\s+/gi },
  {
    do: 'takeOffChannel', between: /\s+(?:on|in)\s+/gi,
    said: /^(?:(?:i|we) (?:(?:do not|don['’]?t) (?:want|need)|no longer (?:want|need))(?: to (?:see|have))?|no more|stop (?:playing|showing)|(?:do not|don['’]?t|never) (?:play|show|put))\s+(.+?)(?:\s+(?:any ?more|any longer|again))?$/i,
  },
  { do: 'putBackOnChannel', said: /^(?:put|add|include|allow)\s+(.+?)(?:\s+again)?$/i, between: /\s+(?:back\s+)?(?:on to|onto|on|into|in|to)\s+/gi },
  { do: 'putBackOnChannel', said: /^(?:bring|let|get|return|restore|have)\s+(.+)$/i, between: /\s+back\s+(?:on to|onto|on|into|in|to)\s+/gi },
  { do: 'putBackOnChannel', said: /^(?:let|play|show|have)\s+(.+)\s+again$/i, between: /\s+(?:on|in)\s+/gi },
];
/**
 * Single titles that a channel should leave out, or may play again. The channel is one there is, or is called a channel,
 * or is the one talked about last. Everything else is left to the lists.
 */
function readTitles(text: string, isList: (name: string) => boolean, onList: boolean, { known, last }: KnownChannels): ChannelEdit | undefined {
  const said = text.replace(/[,\s]+(?:please|thanks|thank you)$/i, '');
  const step = (what: ChannelEdit['do'], find: string, channel?: string): ChannelEdit | undefined => {
    const titles = unquote(find.replace(/^(?:off|back)\s+(?=\S)/i, ''));
    return titles ? { do: what, ...(channel === undefined || THIS.test(channel) ? {} : { channel: unquote(channel) }), find: titles } : undefined;
  };
  for (const kind of TITLES) {
    const words = kind.said.exec(said)?.[1];
    if (words === undefined) continue;
    const places = [...words.matchAll(kind.between)].map((x): [string, string] => [words.slice(0, x.index), unquote(words.slice(x.index + x[0].length))]);
    // A name that both a list and a channel have is left to the lists too, where it becomes a question.
    const at = places.find(([, name]) => !LISTS.test(name) && known(name) && (saysChannel(name) || !isList(name)))
      ?? places.findLast(([, name]) => (last && THIS.test(name)) || (saysChannel(name) && (nameless(name) || (OWN.test(name) && /\bchannels?\b/i.test(name)) || (!onList && !isList(name)))));
    if (at) return step(kind.do, ...at);
  }
  if (!last || onList) return undefined;
  // "Take Low Tide off", with a channel on the table.
  const off = /^(?:take|remove|drop|delete|get rid of|leave|keep)\s+(.+?)(\s+(?:off|out))?$/i.exec(said);
  const on = /^(?:put|add|bring|let|include)\s+(.+?)(?:\s+back)?(?:\s+(?:on|in))?$/i.exec(said);
  const what = unquote((off ?? on)?.[1] ?? '');
  if (!what || (/^(?:leave|keep)/i.test(said) && !off?.[2]) || LISTS.test(what) || saysChannel(what) || known(what) || isList(what) || /\s(?:from|off|out of|to|into)\s/i.test(what)) return undefined;
  return step(off ? 'takeOffChannel' : 'putBackOnChannel', what);
}
/** "The comedy channel and the crime channel", "the comedy and crime channels". */
function apart(edit: ChannelEdit, known: (name: string) => boolean): ChannelEdit[] {
  const { channel } = edit;
  if (edit.do === 'renameChannel' || !channel || known(channel)) return [edit];
  const names = channel.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+)/i).filter(Boolean);
  const each = /\b(?:channels|stations)$/i.test(channel) || names.every(saysChannel);
  return each && names.length > 1 ? names.map((name) => ({ ...edit, channel: name })) : [edit];
}

/** The steps of a job, or undefined when any part of it is not understood. `last` is true when there is a list "it" can mean. */
export function readSteps(text: string, known: (name: string) => boolean, last = false, channels: KnownChannels = NO_CHANNELS): Job[] | undefined {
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
    const onList = before ? isListStep(before) : last && !channels.last;
    const edit = readEdit(words, known, onList, { known: channels.known, last: before ? !isListStep(before) : channels.last });
    if (edit) {
      steps.push(...apart(edit, channels.known));
      continue;
    }
    const channel = readChannel(words);
    const titles = channel ? undefined : readTitles(words, known, onList, { known: channels.known, last: before ? !isListStep(before) : channels.last });
    if (titles) {
      steps.push(...apart(titles, channels.known));
      continue;
    }
    const step = channel ?? readOne(words, known, last || steps.some(isListStep));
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
export const makesChannel = (text: string): boolean => channelIn(spare(text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '').replace(POLITE, '')).said) !== undefined;

/** Asks to change or delete a channel. Where a title may be typed as well, it has to be plain: "Drop Station Seven" may be a film. */
function editsChannel(text: string): boolean {
  const words = text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '').replace(POLITE, '');
  const edit = readEdit(words, () => false, false, NO_CHANNELS) ?? readTitles(words, () => false, false, NO_CHANNELS);
  if (!edit) return false;
  if (edit.all) return true;
  const { channel = '' } = edit;
  return !nameless(channel) && OWN.test(channel) && (/\bchannels?\b/i.test(channel) || /^(?:my|our)\s/i.test(channel)) && (edit.do !== 'renameChannel' || edit.title !== undefined);
}

/** A job for the console, typed where a title to watch was expected. */
export const isJob = (text: string): boolean =>
  makesChannel(text) || editsChannel(text) ||
  /^(?:create|make|build|start|put together|set up|rename|delete|sort|shuffle|add|remove|fill)\s.*\b(?:play ?list|collection)\b/i.test(text.trim().replace(POLITE, ''));

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'fifteen', 'twenty'];
const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 20];
/** "10 cosy comedies" is ten of them. */
export function takeCount(find: string): { find: string; count?: number } {
  const m = new RegExp(`^(?:the\\s+)?(?:(?:top|best|first)\\s+)?(\\d{1,2}|${WORDS.join('|')})\\s+(\\D.*)$`, 'i').exec(find);
  const count = m && (Number(m[1]) || VALUES[WORDS.indexOf((m[1] ?? '').toLowerCase())]);
  return count && m[2] ? { find: /\b(?:top|best)\b/i.test(find.slice(0, 12)) ? `best ${m[2]}` : m[2], count } : { find };
}
