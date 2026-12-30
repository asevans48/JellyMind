/** The player's logic against a video that is only pretended. What Vega's own does is in the comments of the pretence. */
import type { Card } from '@jellymind/app-logic';
import { JellyfinError, PlaybackRefused, type PlaybackPlan } from '@jellymind/jellyfin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Choice, Film } from '../src/logic/film.ts';
import { PATIENCE_MS, Player, type Happening, type Key, type Showing } from '../src/logic/player.ts';

const card = (id: string): Card => ({ id, type: 'Episode', title: id, genres: [], overview: '', favourite: false, played: false, position: 0 });

class Pretend implements Showing {
  time = 0;
  paused = false;
  broken = false;
  /** It shows the last second after a jump there, but neither runs nor says that it is over. */
  stuck = false;
  closed = false;
  /** How long a jump takes. */
  slow = 100;
  readonly happened: (what: Happening) => void;
  readonly log: string[];
  readonly length: number;
  #timer: ReturnType<typeof setInterval>;
  constructor(plan: PlaybackPlan, happened: (what: Happening) => void, log: string[], length: number) {
    this.happened = happened;
    this.log = log;
    this.length = length;
    this.#timer = setInterval(() => {
      if (this.broken || this.stuck || this.paused || this.time >= this.length) return;
      this.time += 0.1;
      if (this.time >= this.length) happened('ended');
    }, 100);
    if (plan.start) this.#to(plan.start);
  }
  /** After a jump, Vega says where it was for a moment longer. */
  #to(at: number): void {
    setTimeout(() => this.happened('landed'), this.slow);
    setTimeout(() => (this.time = at), this.slow + 200);
  }
  play(): void {
    this.paused = false;
  }
  pause(): void {
    this.paused = true;
  }
  jump(to: number): void {
    this.log.push(`jump ${to}`);
    this.#to(to);
  }
  async close(): Promise<void> {
    await new Promise((r) => setTimeout(r, 100));
    clearInterval(this.#timer);
    this.closed = true;
    this.log.push('closed');
  }
}

let log: string[];
let shown: Pretend[];
let plans: { start: number; choice: Choice; before: string | undefined }[];
let trouble: { open?: Error; plan?: Error; black?: boolean };
let player: Player;
/** What the channel of a test plays after each title. */
let line: Record<string, string[] | Error>;
const FILMS: Record<string, Partial<Film>> = {
  film: { subtitle: '', sounds: [{ index: 1, label: 'English' }, { index: 2, label: 'Commentary' }], subtitles: [{ index: 3, label: 'English' }] },
  one: { next: card('two'), intro: { start: 2, end: 30 } }, two: { duration: 20 },
};
beforeEach(() => {
  vi.useFakeTimers();
  [log, shown, plans, trouble, line] = [[], [], [], {}, {}];
  player = new Player(async (id, fromStart, on): Promise<Film> => {
    if (trouble.open) throw trouble.open;
    const film = { itemId: id, title: id, subtitle: 'S1 E1', duration: 400, startAt: fromStart ? 0 : 100, sounds: [], subtitles: [], ...FILMS[id] };
    return {
      ...film, startAt: Math.min(film.startAt, film.duration / 4),
      plan: async (start, choice, before) => {
        plans.push({ start, choice, before: before?.playSessionId });
        if (trouble.plan) throw trouble.plan;
        return { kind: 'stream', work: 'converted', reasons: [], url: 'secret', itemId: id, mediaSourceId: id, playSessionId: `${id}${plans.length}`, start, audioIndex: choice.sound ?? 1 };
      },
      done: async (plan) => void log.push(`done ${plan.playSessionId}`),
      record: async (at, moment) => void log.push(`${moment} ${id} ${Math.round(at)}`),
      after: async () => (id === 'film' ? card('two') : undefined),
      ...(on ? { channel: { title: on.title, follows: async () => {
        log.push(`asks after ${id} ${on.round}`);
        const next = line[id] ?? [];
        if (next instanceof Error) throw next;
        return next.map((n) => ({ card: card(n), on: { ...on, round: on.round + 1 } }));
      } } } : {}),
    };
  }, async (plan, happened) => {
    const video = new Pretend(plan, happened, log, FILMS[plan.itemId]?.duration ?? 400);
    video.broken = trouble.black ?? false;
    shown.push(video);
    return video;
  });
});
afterEach(async () => {
  const closing = player.close();
  await vi.advanceTimersByTimeAsync(6000);
  await closing;
  vi.useRealTimers();
});
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const press = (...keys: Key[]) => {
  for (const k of keys) {
    player.key(k);
    player.released();
  }
};
const playing = async (id: string, fromStart = false) => {
  void player.start(id, fromStart);
  await wait(2);
  expect(player.state()).toMatchObject({ phase: 'playing', waiting: false });
};

describe('playing', () => {
  it('begins at the place that was kept, and tells that and how far it is', async () => {
    void player.start('film');
    await wait(0.2);
    expect(player.state()).toMatchObject({ phase: 'opening', at: 100, title: 'film' });
    await wait(24);
    expect(plans).toEqual([{ start: 100, choice: { subtitle: null }, before: undefined }]);
    expect(log[0]).toBe('start film 100');
    expect(log.slice(1)).toEqual([expect.stringMatching(/^tick film 11[01]$/), expect.stringMatching(/^tick film 12[01]$/)]);
  });
  it('leaves in the one safe order: the player, the conversion, the place', async () => {
    await playing('film');
    await wait(5);
    void player.close();
    await wait(1);
    expect(log.slice(1)).toEqual(['closed', 'done film1', expect.stringMatching(/^stop film 10[67]$/)]);
    expect(player.state().phase).toBe('closed');
  });
  it('tells Jellyfin also when the viewer left before anything was shown', async () => {
    void player.start('film');
    await wait(0);
    void player.close();
    await wait(1);
    expect(log).toContain('done film1');
    expect(log.join()).not.toMatch(/start|stop/);
  });
  it('tells no place while paused, and stands still for as long as the viewer likes', async () => {
    await playing('film');
    press('play');
    const before = log.length;
    await wait(300);
    expect(player.state()).toMatchObject({ phase: 'playing', paused: true, controls: true });
    expect(log.length).toBe(before);
    press('play');
    await wait(2);
    expect(player.state()).toMatchObject({ paused: false, waiting: false });
  });
  it('is paused by a voice command too', async () => {
    await playing('film');
    shown[0]?.pause();
    shown[0]?.happened('paused');
    expect(player.state()).toMatchObject({ paused: true, controls: true });
  });
});

describe('moving', () => {
  it('makes one jump of quick presses, and shows at once where it leads', async () => {
    await playing('film');
    const at = player.state().at;
    press('right', 'right', 'ahead', 'left');
    expect(player.state().at).toBeCloseTo(at + 40, 0);
    await wait(0.6);
    expect(log.filter((l) => l.startsWith('jump'))).toHaveLength(1);
    // Vega still says the old place now.
    expect(player.state().at).toBeCloseTo(at + 40, 0);
    await wait(2);
    expect(player.state().at).toBeGreaterThan(at + 40);
  });
  it('waits for a slow jump to land, and then goes only to the newest place', async () => {
    await playing('film');
    shown[0]!.slow = 3000;
    const at = player.state().at;
    for (let i = 0; i < 5; i++) {
      press('ahead');
      await wait(0.6);
    }
    const jumps = () => log.filter((l) => l.startsWith('jump'));
    expect(jumps()).toHaveLength(1);
    expect(player.state()).toMatchObject({ waiting: true });
    const there = player.state().at;
    expect(there).toBeGreaterThan(at + 100);
    await wait(2);
    expect(jumps()).toHaveLength(2);
    expect(jumps()[1]).toBe(`jump ${there}`);
    await wait(5);
    expect(jumps()).toHaveLength(2);
    expect(player.state()).toMatchObject({ waiting: false });
    expect(player.state().at).toBeGreaterThan(there);
  });
  it('asks once for the last second, however often it is pressed', async () => {
    await playing('film');
    shown[0]!.slow = 3000;
    shown[0]!.stuck = true;
    for (let i = 0; i < 60; i++) press('ahead');
    for (let i = 0; i < 6; i++) {
      press('ahead');
      await wait(0.6);
    }
    expect(log.filter((l) => l.startsWith('jump'))).toEqual(['jump 399']);
  });
  it('stays within the film, and goes faster while the key is held', async () => {
    await playing('film');
    press('back', 'back', 'back', 'back', 'back');
    expect(player.state().at).toBe(0);
    for (let i = 0; i < 10; i++) player.key('right');
    expect(player.state().at).toBe(6 * 10 + 4 * 30);
    for (let i = 0; i < 20; i++) player.key('right');
    expect(player.state().at).toBe(399);
  });
  it('can be done while paused', async () => {
    await playing('film');
    press('play', 'right');
    await wait(3);
    expect(player.state()).toMatchObject({ paused: true, waiting: false });
  });
});

describe('the controls', () => {
  it('hide after a while, and come back with any key', async () => {
    await playing('film');
    await wait(5);
    expect(player.state().controls).toBe(false);
    press('down');
    expect(player.state()).toMatchObject({ controls: true, spot: 'bar', paused: false });
    press('down');
    expect(player.state().spot).toBe('tracks');
    await wait(5);
    expect(player.state()).toMatchObject({ controls: false, spot: 'bar' });
  });
  it('change the sound and the subtitles at the same place', async () => {
    await playing('film');
    press('down', 'down', 'select');
    expect(player.state().menu?.columns.map((c) => [c.title, c.tracks.find((t) => t.chosen)?.label])).toEqual([['Sound', 'English'], ['Subtitles', 'Off']]);
    press('down', 'select');
    await wait(2);
    expect(plans[1]).toMatchObject({ choice: { sound: 2, subtitle: null }, before: 'film1' });
    expect(plans[1]?.start).toBeGreaterThanOrEqual(100);
    press('down', 'down', 'select', 'right', 'down', 'select');
    await wait(2);
    expect(plans[2]).toMatchObject({ choice: { sound: 2, subtitle: 3 }, before: 'film2' });
    // It is one viewing to Jellyfin.
    expect(log.filter((l) => /^(?:start|stop)/.test(l))).toHaveLength(1);
    expect(shown.map((s) => s.closed)).toEqual([true, true, false]);
  });
  it('keep the place when the viewer leaves in the middle of such a change', async () => {
    await playing('film');
    press('down', 'down', 'select', 'down', 'select');
    void player.close();
    await wait(2);
    expect(log[1]).toBe('closed');
    expect(log.slice(2).toSorted()).toEqual(['done film1', expect.stringMatching(/^stop film 10/)]);
    expect(shown.every((s) => s.closed)).toBe(true);
  });
  it('close the choice of tracks first when Back is pressed', async () => {
    await playing('film');
    press('down', 'down', 'select');
    expect(player.back()).toBe(false);
    expect(player.state().menu).toBeUndefined();
    expect(player.back()).toBe(true);
  });
  it('offer to skip the opening titles', async () => {
    void player.start('one', true);
    await wait(4);
    expect(player.state()).toMatchObject({ offer: 'intro', spot: 'skip' });
    press('select');
    await wait(2);
    expect(log).toContain('jump 30');
    expect(player.state()).toMatchObject({ offer: undefined, spot: 'bar', paused: false });
  });
});

describe('the end', () => {
  const toTheEnd = async (id: string) => {
    await playing(id);
    for (let i = 0; i < 12; i++) press('ahead');
    await wait(4);
  };
  it('starts the next episode after a countdown', async () => {
    await toTheEnd('one');
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'two' }, alike: false });
    expect(log.slice(-3)).toEqual(['closed', 'done one1', 'stop one 400']);
    await wait(12);
    expect(player.state()).toMatchObject({ phase: 'playing', title: 'two' });
  });
  it('is over too when the video stands still at its last second and says nothing', async () => {
    await player.start('one', true);
    await wait(2);
    shown[0]!.stuck = true;
    for (let i = 0; i < 50; i++) press('ahead');
    await wait(3);
    expect(player.state()).toMatchObject({ phase: 'playing', waiting: true });
    await wait(3);
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'two' } });
  });
  it('waits for the viewer who said not to, and leaves at the second no', async () => {
    await toTheEnd('one');
    press('right', 'select');
    await wait(60);
    expect(player.state()).toMatchObject({ phase: 'ended', seconds: undefined });
    press('select');
    await wait(1);
    expect(player.state().phase).toBe('closed');
  });
  it('goes on at once when told to, also before the end', async () => {
    await playing('one');
    press('down', 'down', 'select');
    await wait(3);
    expect(player.state()).toMatchObject({ phase: 'playing', title: 'two' });
    expect(log).toContainEqual(expect.stringMatching(/^stop one 10/));
  });
  it('suggests something like the film, and leaves when there is nothing', async () => {
    await toTheEnd('film');
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'two' }, alike: true });
    press('select');
    await wait(25);
    expect(player.state().phase).toBe('closed');
  });
  it('is no end when the stream breaks off long before it', async () => {
    await playing('film');
    shown[0]?.happened('ended');
    await wait(1);
    expect(player.state()).toMatchObject({ phase: 'failed', mayRetry: true });
    expect(log.at(-1)).toMatch(/^stop film 10/);
  });
});

describe('what goes wrong', () => {
  it('is said when nothing shows, and the place stays as it was', async () => {
    trouble.black = true;
    void player.start('film');
    await wait(PATIENCE_MS / 1000 - 1);
    expect(player.state().phase).toBe('opening');
    await wait(2);
    expect(player.state()).toMatchObject({ phase: 'failed', mayRetry: true, problem: expect.stringContaining('does not start') });
    expect(log).toEqual(['closed', 'done film1']);
    trouble.black = false;
    press('select');
    await wait(2);
    expect(player.state()).toMatchObject({ phase: 'playing' });
    expect(plans[1]?.start).toBe(100);
  });
  it('is said when the film stops coming', async () => {
    await playing('film');
    if (shown[0]) shown[0].broken = true;
    await wait(2);
    expect(player.state()).toMatchObject({ phase: 'playing', waiting: true });
    await wait(30);
    expect(player.state()).toMatchObject({ phase: 'failed', problem: expect.stringContaining('stopped coming') });
  });
  it('is told once, however often the player says so', async () => {
    await playing('film');
    for (let i = 0; i < 3; i++) shown[0]?.happened('failed');
    await wait(1);
    expect(log.filter((l) => l.startsWith('done'))).toHaveLength(1);
    expect(JSON.stringify(player.state())).not.toContain('secret');
  });
  it('is not tried again when that is no use', async () => {
    trouble.plan = new PlaybackRefused('not-allowed');
    void player.start('film');
    await wait(1);
    expect(player.state()).toMatchObject({ phase: 'failed', mayRetry: false, spot: 'no', problem: expect.stringContaining('may not do that') });
    // Until the key is let go, or it would press the button on the page behind.
    player.key('select');
    await wait(1);
    expect(player.state().phase).toBe('failed');
    player.released();
    await wait(1);
    expect(player.state().phase).toBe('closed');
  });
  it('can be Jellyfin being away', async () => {
    trouble.open = new JellyfinError({ code: 'ECONNREFUSED' });
    void player.start('film');
    await wait(1);
    expect(player.state()).toMatchObject({ phase: 'failed', mayRetry: true, problem: 'Jellyfin could not be reached' });
    delete trouble.open;
    press('play');
    await wait(2);
    expect(player.state().phase).toBe('playing');
  });
});

describe('a channel', () => {
  const on = { id: 'c', round: 0, title: 'Cold' };
  const begin = async (id: string) => {
    void player.start(id, false, on);
    await wait(2);
    expect(player.state()).toMatchObject({ phase: 'playing', channel: 'Cold' });
  };
  it('asks what follows once a title has begun, and goes on with that and not with the next episode', async () => {
    line = { one: ['film', 'two'], film: ['two'] };
    await begin('one');
    expect(log.slice(0, 2)).toEqual(['start one 100', 'asks after one 0']);
    expect(player.state().buttons).toEqual(['next']);
    for (let i = 0; i < 12; i++) press('ahead');
    await wait(4);
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'film' }, alike: false, channel: 'Cold' });
    await wait(13);
    expect(player.state()).toMatchObject({ phase: 'playing', title: 'film' });
    expect(log).toContain('asks after film 1');
    press('down', 'down', 'right', 'select');
    await wait(3);
    expect(player.state()).toMatchObject({ phase: 'playing', title: 'two' });
    expect(log).toContain('asks after two 2');
  });
  it('goes on with what it knew when it cannot ask again, and asks once more at the end', async () => {
    line = { one: ['two', 'film'], two: new Error('away') };
    await begin('one');
    press('down', 'down', 'select');
    await wait(3);
    expect(player.state()).toMatchObject({ title: 'two', buttons: ['next'] });
    // It is short, and the rest of what was known follows.
    await wait(18);
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'film' } });
    line = { film: new Error('away') };
    await wait(13);
    expect(player.state()).toMatchObject({ title: 'film', buttons: ['tracks'] });
    line = { film: ['one'] };
    for (let i = 0; i < 12; i++) press('ahead');
    await wait(4);
    expect(player.state()).toMatchObject({ phase: 'ended', next: { id: 'one' } });
  });
  it('is left at its end when nothing more is on it, and suggests nothing of its own', async () => {
    await begin('two');
    await wait(20);
    expect(player.state()).toMatchObject({ phase: 'closed' });
  });
});
