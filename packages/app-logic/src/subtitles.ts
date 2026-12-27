export interface Cue {
  start: number;
  end: number;
  text: string;
}

const seconds = (t: string) => t.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
const TIMES = /^((?:\d+:)?\d\d:\d\d\.\d{3})\s+-->\s+((?:\d+:)?\d\d:\d\d\.\d{3})/;

/** Reads WebVTT as it arrives, in pieces of any size. */
export class CueReader {
  #rest = '';

  push(chunk: string): Cue[] {
    const blocks = (this.#rest + chunk.replaceAll('\r', '')).split('\n\n');
    this.#rest = blocks.pop() ?? '';
    return blocks.flatMap((b) => this.#block(b));
  }
  end(): Cue[] {
    const last = this.#rest;
    this.#rest = '';
    return this.#block(last);
  }
  #block(block: string): Cue[] {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => TIMES.test(l));
    const m = at < 0 ? null : TIMES.exec(lines[at] ?? '');
    if (!m) return [];
    // The text is shown as plain text, so markup is removed and never rendered.
    const text = lines
      .slice(at + 1)
      .join('\n')
      .replace(/<[^>]*>|\{\\[^}]*\}/g, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .trim();
    return text ? [{ start: seconds(m[1] ?? '0'), end: seconds(m[2] ?? '0'), text }] : [];
  }
}
