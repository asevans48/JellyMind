/** A command to the player, typed or spoken. */
export type Control =
  | { do: 'pause' | 'play' | 'restart' | 'next' | 'skip' | 'mute' | 'unmute' | 'fullscreen' | 'louder' | 'quieter' }
  | { do: 'move'; by: number }
  | { do: 'subtitles'; on: boolean; language?: string }
  | { do: 'audio'; language: string };

const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, sixty: 60 };
const LANGUAGES = 'english|spanish|french|german|italian|portuguese|japanese|korean|chinese|mandarin|cantonese|russian|dutch|swedish|norwegian|danish|finnish|polish|turkish|arabic|hindi|greek|hebrew|czech|hungarian|thai';
const RULES: [RegExp, (m: RegExpExecArray) => Control][] = [
  [/^(?:pause|stop|hold on|wait)$/, () => ({ do: 'pause' })],
  [/^(?:play|resume|unpause|continue|carry on|keep going)$/, () => ({ do: 'play' })],
  [/^(?:start over|restart|(?:play )?from the (?:beginning|start))$/, () => ({ do: 'restart' })],
  [/^(?:skip|play|go to)?(?: the)? ?next(?: episode| one)?$/, () => ({ do: 'next' })],
  [/^skip(?: the| this)?(?: intro| recap| opening| credits)?$/, () => ({ do: 'skip' })],
  [/^mute$/, () => ({ do: 'mute' })], [/^unmute$/, () => ({ do: 'unmute' })],
  [/^(?:exit )?full ?screen$/, () => ({ do: 'fullscreen' })],
  [/^(?:louder|volume up|turn it up)$/, () => ({ do: 'louder' })], [/^(?:quieter|volume down|turn it down)$/, () => ({ do: 'quieter' })],
  [/^(?:turn )?(?:the )?(?:subtitles|captions) off$|^(?:turn off|no) (?:the )?(?:subtitles|captions)$/, () => ({ do: 'subtitles', on: false })],
  [/^(?:turn )?(?:the )?(?:subtitles|captions)(?: on)?$|^turn on (?:the )?(?:subtitles|captions)$/, () => ({ do: 'subtitles', on: true })],
  [new RegExp(`^(?:turn on |show )?(${LANGUAGES}) (?:subtitles|captions)$|^(?:subtitles|captions) in (${LANGUAGES})$`), (m) => ({ do: 'subtitles', on: true, language: (m[1] ?? m[2]) as string })],
  [new RegExp(`^(?:switch to |play )?(${LANGUAGES}) (?:audio|sound)$|^audio in (${LANGUAGES})$`), (m) => ({ do: 'audio', language: (m[1] ?? m[2]) as string })],
  [/^(?:go |skip |jump )?(back|backwards?|forwards?|ahead|rewind)(?: (?:by )?(\d+|[a-z]+) ?(seconds?|secs?|s|minutes?|mins?|m))?$/, (m) => {
    const n = m[2] ? (NUMBERS[m[2]] ?? Number(m[2])) : m[1]?.startsWith('b') || m[1] === 'rewind' ? 10 : 30;
    return { do: 'move', by: (/^(?:b|r)/.test(m[1] ?? '') ? -1 : 1) * n * (m[3]?.startsWith('m') ? 60 : 1) };
  }],
];

export function readControl(text: string): Control | undefined {
  const said = text.trim().toLowerCase().replace(/[.!?,]+/g, '').replace(/^(?:please|can you|could you) | please$/g, '').replace(/\s+/g, ' ');
  for (const [rule, make] of RULES) {
    const m = rule.exec(said);
    if (!m) continue;
    const control = make(m);
    if (control.do === 'move' && !Number.isFinite(control.by)) return undefined;
    return control;
  }
  return undefined;
}
