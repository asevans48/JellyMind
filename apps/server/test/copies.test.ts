import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeEmbedder } from '@jellymind/ai';
import { loadConfig } from '@jellymind/contracts';
import { MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import type { SearchStore } from '@jellymind/store';
import { DuckDbStore, ftsExtensionIn } from '@jellymind/store-duckdb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Copies, copiesIn } from '../src/copies.ts';
import { manage } from '../src/manage.ts';
import { run } from '../src/run.ts';

const vendor = join(import.meta.dirname, '../../../vendor');
const ftsExtension = ftsExtensionIn(vendor);
let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'jellymind copies '))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('copies on a schedule', () => {
  const copying = (over: Partial<ConstructorParameters<typeof Copies>[0]> = {}) => {
    const clock = { now: new Date('2026-01-01T03:00:00Z') };
    const said: string[] = [];
    const store = { copyTo: async (path: string) => writeFileSync(path, 'copy') } as unknown as SearchStore;
    const copies = new Copies({ store, folder: join(folder, 'copies'), everyHours: 24, keep: 3, log: (l) => said.push(l), now: () => clock.now, ...over });
    copies.stop();
    return { copies, said, later: (hours: number) => (clock.now = new Date(clock.now.getTime() + hours * 3_600_000)) };
  };
  it('are made when due, also after a restart, and the oldest go', async () => {
    const { copies, later } = copying();
    expect(await copies.makeIfDue()).toBe(true);
    later(23);
    expect(await copies.makeIfDue()).toBe(false);
    writeFileSync(join(folder, 'copies', 'mine.duckdb'), 'not ours');
    for (let i = 0; i < 5; i++) {
      later(24);
      expect(await copies.makeIfDue()).toBe(true);
    }
    expect(copiesIn(join(folder, 'copies'))).toHaveLength(3);
    expect(readdirSync(join(folder, 'copies'))).toContain('mine.duckdb');
    // The clock was set back.
    later(-1000);
    expect(await copies.makeIfDue()).toBe(true);
  });
  it('that fail leave the older ones alone and say so', async () => {
    const good = copying({ keep: 1 });
    await good.copies.makeIfDue();
    const { copies, later } = copying({ keep: 1, store: { copyTo: async () => Promise.reject(new Error('disk full')) } as unknown as SearchStore });
    later(48);
    expect(await copies.makeIfDue()).toBe(false);
    expect(copiesIn(join(folder, 'copies'))).toHaveLength(1);
  });
  it('are not made for Postgres, or when set to 0, and that is said once', () => {
    expect(copying({ store: {} as SearchStore }).said).toEqual([expect.stringContaining('Postgres')]);
    for (const off of [{ keep: 0 }, { everyHours: 0 }]) expect(copying(off).said).toEqual([expect.stringContaining('No copies')]);
  });
});

// Fetched by `pnpm model`.
describe.skipIf(!existsSync(ftsExtension))('a database that is damaged or gone', () => {
  const index = () => join(folder, 'jellymind.duckdb');
  const who = { source: 's', viewer: 'v' };
  const row = (stars: number) => ({ kind: 'rating', id: 'a', value: { stars } });
  const restore = (name: string) => {
    const said: string[] = [];
    return manage(['restore', name, '--settings', join(folder, 'settings.env')], { platform: process.platform, env: {}, shell: async () => '', waitMs: 0, say: (l) => said.push(l) }).then(() => said);
  };
  const serve = async () => {
    const mock = await new MockJellyfin().start();
    try {
      const server = await run({
        config: loadConfig({ JELLYMIND_JELLYFIN_URL: mock.url, JELLYMIND_JELLYFIN_API_KEY: MOCK_API_KEY, JELLYMIND_JELLYFIN_USERNAME: 'demo' }),
        host: '127.0.0.1', port: 0, file: index(), vendor, copies: { folder: join(folder, 'copies'), everyHours: 24, keep: 7 }, builtIn: async () => new FakeEmbedder(),
      });
      await server.synced;
      await server.close();
    } finally {
      await mock.stop();
    }
  };
  it('is never replaced by the server, and comes back from a copy', async () => {
    writeFileSync(join(folder, 'settings.env'), '');
    await serve();
    const store = await DuckDbStore.open({ path: index(), ftsExtension });
    await store.viewers.put(who, [row(5)]);
    mkdirSync(join(folder, 'copies'));
    const copy = 'jellymind-2026-01-01T03-00-00Z.duckdb';
    await store.copyTo(join(folder, 'copies', copy));
    await store.viewers.put(who, [row(1)]);
    await store.close();

    const good = readFileSync(index());
    const damaged = Buffer.concat([Buffer.from('not a database'), good.subarray(14)]);
    writeFileSync(index(), damaged);
    await expect(serve()).rejects.toThrow('was left as it is');
    expect(readFileSync(index()).equals(damaged)).toBe(true);
    rmSync(index());
    await expect(serve()).rejects.toThrow('is gone, but there are copies');
    expect(existsSync(index())).toBe(false);
    writeFileSync(index(), good);

    await expect(restore('jellymind-2026-01-02T03-00-00Z.duckdb')).rejects.toThrow('no copy called');
    writeFileSync(join(folder, 'copies', 'jellymind-2026-01-03T03-00-00Z.duckdb'), 'damaged');
    await expect(restore('newest')).rejects.toThrow('nothing was changed');
    expect(readFileSync(index()).equals(good)).toBe(true);
    await restore(copy);
    const aside = readdirSync(folder).filter((n) => n.includes('before-restore'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(folder, aside[0] ?? '')).equals(good)).toBe(true);
    await serve();
    const after = await DuckDbStore.open({ path: index(), ftsExtension });
    expect(await after.viewers.rows(who)).toEqual([row(5)]);
    await after.close();
  }, 60_000);
});
