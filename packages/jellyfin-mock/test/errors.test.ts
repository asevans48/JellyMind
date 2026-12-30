import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import type { JellyfinConfig } from '@jellymind/contracts';
import { JellyfinClient, JellyfinError } from '@jellymind/jellyfin';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LIBRARY, MOCK_USER, MockJellyfin } from '../src/index.ts';

const TOKEN = 'token-that-must-not-leak';
const PASSWORD = 'password-that-must-not-leak';
const SECRET = 'code-that-must-not-leak';
const ANSWER = 'answer-that-must-not-leak';
const ID = LIBRARY[0]?.Id ?? '';

let mock: MockJellyfin;
beforeEach(async () => {
  mock = await new MockJellyfin().start();
});
afterEach(() => mock.stop());

const client = (url: string, over: Partial<JellyfinConfig> = {}) =>
  new JellyfinClient(
    { url, apiKey: TOKEN, userId: 'f'.repeat(32), readOnly: false, allowTranscode: true, allowSignIn: true, ...over },
    { deviceId: 'test', deviceName: 'test', version: '0' },
  );

/** Everything that printing an error, or sending it somewhere, could show. */
function shown(e: unknown): string {
  const parts: string[] = [];
  for (let at = e; at instanceof Error; at = at.cause) {
    const all: Record<string, unknown> = {};
    for (const key in at) all[key] = (at as unknown as Record<string, unknown>)[key];
    for (const key of Object.getOwnPropertyNames(at)) all[key] = (at as unknown as Record<string, unknown>)[key];
    parts.push(JSON.stringify(at), inspect(all, { depth: 10 }), inspect(at, { depth: 10, showHidden: true }), String(at), String(at.stack));
  }
  return parts.join('\n');
}
async function failure(call: Promise<unknown>): Promise<JellyfinError> {
  const e: unknown = await call.then(() => undefined, (reason: unknown) => reason);
  expect(e).toBeInstanceOf(JellyfinError);
  const text = shown(e);
  for (const secret of [TOKEN, PASSWORD, SECRET, ANSWER, 'Authorization']) expect(text).not.toContain(secret);
  return e as JellyfinError;
}

const CALLS: [string, (c: JellyfinClient) => Promise<unknown>][] = [
  ['a read', (c) => c.itemsById([ID])],
  ['a write', (c) => c.setPlayed(ID, true)],
  ['a report', (c) => c.reportStart({ ItemId: ID })],
  ['a new list', (c) => c.createPlaylist('Boats', [ID])],
  ['signing in, through the SDK', (c) => c.signIn(MOCK_USER.username, PASSWORD)],
  ['a Quick Connect code', (c) => c.quickConnectFinish(SECRET)],
  ['trying a key', (c) => c.useApiKey(TOKEN)],
  ['stopping a conversion', (c) => c.stopConversion('a'.repeat(32))],
];

it.each(CALLS.filter(([name]) => !['a Quick Connect code', 'trying a key'].includes(name)))('%s that is refused says only the status', async (_, call) => {
  const e = await failure(call(client(mock.url)));
  expect([e.status, e.code, e.message]).toEqual([401, undefined, 'Jellyfin answered 401']);
});

it.each(CALLS)('%s says why when nothing answers', async (_, call) => {
  const { url } = mock;
  await mock.stop();
  const e = await failure(call(client(url)));
  expect([e.status, e.code, e.message]).toEqual([undefined, 'ECONNREFUSED', 'Jellyfin did not answer (ECONNREFUSED)']);
});

it.each(CALLS)('%s keeps back what the server answered', async (_, call) => {
  const server = createServer((req, res) => {
    res.writeHead(500, { 'X-Echo': ANSWER, 'Content-Type': 'application/json' }).end(JSON.stringify({ ANSWER, was: req.headers.authorization }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const e = await failure(call(client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
    expect(e.status).toBe(500);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
