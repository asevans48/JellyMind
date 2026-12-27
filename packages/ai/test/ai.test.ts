import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FakeAiProvider, OpenAiCompatibleProvider } from '../src/index.ts';

const KEY = 'sk-test-not-real';
let server: Server;
let url: string;
let status: number;
let reply: unknown;
let seen: { path?: string; auth?: string; body?: Record<string, unknown> };

beforeEach(async () => {
  status = 200;
  seen = {};
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += String(c)));
    req.on('end', () => {
      seen = { path: req.url, auth: req.headers.authorization, body: text ? JSON.parse(text) : undefined };
      res.writeHead(status, { Location: '/elsewhere' }).end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => void server.close());

const provider = (dimensions?: number) =>
  new OpenAiCompatibleProvider({ baseUrl: url, apiKey: KEY, embeddings: { model: 'e', dimensions }, llm: { model: 'c' } });
const Shape = z.object({ year: z.number() });
const ask = () => provider().chatJson({ system: 's', user: 'u', name: 'shape', schema: Shape });
const says = (content: string, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content } }] });

describe('OpenAiCompatibleProvider', () => {
  it('adds /v1 once and sends the key as a bearer token', async () => {
    reply = { data: [{ id: 'm' }] };
    expect(await provider().listModels()).toEqual(['m']);
    expect(seen).toMatchObject({ path: '/v1/models', auth: `Bearer ${KEY}` });
    await new OpenAiCompatibleProvider({ baseUrl: `${url}/v1` }).listModels();
    expect(seen).toMatchObject({ path: '/v1/models', auth: undefined });
  });

  it('returns vectors in input order', async () => {
    reply = { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] };
    expect(await provider(2).embed(['a', 'b'])).toEqual([[1, 0], [0, 1]]);
    expect(seen.body).toMatchObject({ model: 'e', input: ['a', 'b'], dimensions: 2 });
  });

  it.each([
    ['a missing vector', 2, [{ index: 0, embedding: [1, 0] }]],
    ['the wrong dimension', 3, [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1] }]],
    ['mixed dimensions', undefined, [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0] }]],
  ])('rejects %s', async (_, dimensions, data) => {
    reply = { data };
    await expect(provider(dimensions).embed(['a', 'b'])).rejects.toMatchObject({ kind: 'bad-reply' });
  });

  it('asks for the schema and validates the answer', async () => {
    reply = says('{"year":1999}');
    expect(await ask()).toEqual({ year: 1999 });
    expect(seen.body?.['response_format']).toMatchObject({ type: 'json_schema', json_schema: { name: 'shape', strict: true } });
  });

  it.each([
    ['prose', says('It was 1999')],
    ['the wrong type', says('{"year":"1999"}')],
    ['a cut-off reply', says('{"year":1999}', 'length')],
    ['no choices', { choices: [] }],
    ['a page that is not JSON', '<html>'],
  ])('rejects %s', async (_, r) => {
    reply = r;
    await expect(ask()).rejects.toMatchObject({ kind: 'bad-reply' });
  });

  it('keeps the key and the reply out of errors', async () => {
    status = 401;
    reply = { error: `bad key ${KEY}` };
    const error = await ask().catch((e: unknown) => e as Error);
    expect(error).toMatchObject({ kind: 'http', status: 401 });
    expect(String(error)).not.toContain(KEY);
  });

  it('does not follow redirects', async () => {
    status = 302;
    await expect(provider().listModels()).rejects.toMatchObject({ kind: 'network' });
    expect(seen.path).toBe('/v1/models');
  });

  it('says what is not configured', async () => {
    const bare = new OpenAiCompatibleProvider({ baseUrl: url });
    await expect(bare.embed(['a'])).rejects.toMatchObject({ kind: 'not-configured' });
  });
});

describe('FakeAiProvider', () => {
  it('is deterministic, and shared words mean closer vectors', async () => {
    const fake = new FakeAiProvider();
    const [a = [], b = [], c = []] = await fake.embed(['desert planet war', 'desert planet romance', 'bakery comedy']);
    const dot = (x: number[], y: number[]) => x.reduce((sum, v, i) => sum + v * (y[i] ?? 0), 0);
    expect((await fake.embed(['desert planet war']))[0]).toEqual(a);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
  });
  it('returns canned replies', async () => {
    const fake = new FakeAiProvider({ replies: { u: { year: 1 } } });
    expect(await fake.chatJson({ system: '', user: 'u', name: 's', schema: Shape })).toEqual({ year: 1 });
  });
});
