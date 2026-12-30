import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { largeLibrary, manyUsers, MOCK_API_KEY, MockJellyfin } from '@jellymind/jellyfin-mock';
import { JellyfinClient } from '@jellymind/jellyfin';
import { visibleIds } from '@jellymind/sync';
import { describe, expect, it } from 'vitest';
import { overLimits, percentile, Recorder, stepOf, verdict, type Step } from './load/figures.ts';
import { cleanEnvironment, onlyLoopback, settingsFor } from './load/loopback.ts';
import { Viewer } from './load/viewer.ts';

const ELSEWHERE = ['http://192.0.2.10:8096', 'https://jellyfin.example', 'http://localhost:8096', 'http://127.0.0.1.example', 'http://127.0.0.1@192.0.2.10', 'http://0.0.0.0:8096', 'http://[::1]:8096', 'media-box:8096', ''];

describe('the load test stays on this machine', () => {
  it('refuses every address that is not loopback, wherever one is used', async () => {
    const library = largeLibrary({ titles: 20 });
    const [user] = manyUsers(1, library.titles);
    const here = 'http://127.0.0.1:1234';
    const settings = { jellyfin: here, ai: here, port: 1, apiKey: MOCK_API_KEY, username: 'demo', copyEveryHours: 0 };
    expect(onlyLoopback(here)).toBe(here);
    expect(settingsFor(settings).settings).toContain(`JELLYMIND_JELLYFIN_URL=${here}`);
    for (const address of ELSEWHERE) {
      expect(() => onlyLoopback(address), address).toThrow('refuses');
      expect(() => settingsFor({ ...settings, jellyfin: address })).toThrow('refuses');
      expect(() => settingsFor({ ...settings, ai: address })).toThrow('refuses');
      expect(() => new Viewer(address, user!, library, 1, new Recorder())).toThrow('refuses');
      await expect(new Viewer(here, user!, library, 1, new Recorder()).signIn(address)).rejects.toThrow('refuses');
    }
  });
  it('has no option for an address, and passes none on from its environment', () => {
    for (const option of ['--jellyfin', '--ai', '--server', '--url']) {
      const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, 'load/load.ts'), option, 'http://192.0.2.10:8096'], { encoding: 'utf8' });
      expect(status).toBe(1);
      expect(stderr).toContain(`Unknown option '${option}'`);
    }
    expect(cleanEnvironment({ PATH: '/bin', JELLYMIND_JELLYFIN_URL: 'x', JELLYMIND_AI_API_KEY: 'x', HTTP_PROXY: 'x', https_proxy: 'x', NODE_OPTIONS: 'x' })).toEqual({ PATH: '/bin' });
  });
});

it('invents the same library for the same seed, and hides from each viewer what they may not see', async () => {
  const library = largeLibrary({ titles: 300, seed: 7 });
  expect(largeLibrary({ titles: 300, seed: 7 })).toEqual(library);
  expect(largeLibrary({ titles: 300, seed: 8 }).titles[0]?.Name).not.toBe(library.titles[0]?.Name);
  expect(library.titles).toHaveLength(300);
  expect(new Set(library.titles.map((t) => t.Id)).size).toBe(300);
  const users = manyUsers(5, library.titles);
  const mock = await new MockJellyfin({ library, users }).start();
  try {
    const sizes = new Set<number>();
    for (const u of users) {
      const r = await fetch(`${mock.url}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: u.username, Pw: u.password }) });
      const { AccessToken: apiKey } = (await r.json()) as { AccessToken: string };
      const client = new JellyfinClient({ url: mock.url, apiKey, userId: u.id, readOnly: true, allowTranscode: false, allowSignIn: false }, { deviceId: 'test', deviceName: 'test', version: '0' });
      await client.connect();
      const seen = await visibleIds(client);
      expect(seen).toEqual(new Set(library.titles.filter((t) => !u.hidden.has(t.Id)).map((t) => t.Id)));
      sizes.add(seen.size);
    }
    expect(sizes.size).toBe(4);
  } finally {
    await mock.stop();
  }
});

it('says up to how many viewers the server stayed within the limits', async () => {
  expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
  expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95);
  const step = (viewers: number, search: number, over: Partial<Step> = {}): Step => {
    const recorder = new Recorder();
    recorder.samples.push({ kind: 'plain search', from: 0, ms: search }, { kind: 'question to the language model', from: 0, ms: 9000 });
    return { ...stepOf('', viewers, 1, recorder, { peakMemory: 0, memory: 0, heap: 0, processors: 0 }, { p99: 0, worst: 0 }), ...over };
  };
  expect(verdict([step(1, 10), step(5, 299)], 'a machine')).toContain('up to 5 viewers');
  expect(verdict([step(1, 10), step(5, 301), step(20, 10)], 'a machine')).toMatch(/up to 1 viewer .*With 5: plain search took 301 ms instead of 300/);
  expect(verdict([step(1, 10, { lost: 1 })], 'a machine')).toContain('did not stay within the limits');
  expect(overLimits(step(1, 10, { failed: { 'Home: 500 ': 2 } }))).toEqual(['2 failed']);
});
