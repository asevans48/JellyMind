import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { embedQuery, embeddersFor, ServerEmbedder, type Embedder } from '../src/index.ts';

let server: Server;
let baseUrl: string;
let calls: string[][];
let up: boolean;
beforeEach(async () => {
  calls = [];
  up = true;
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += String(c)));
    req.on('end', () => {
      const { input } = JSON.parse(text) as { input: string[] };
      calls.push(input);
      if (!up) return void res.writeHead(503).end();
      res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [3, 4] })) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => void server.close());

const builtIn: Embedder = { fingerprint: 'local:test', embed: async (texts) => texts.map(() => [1, 0]) };
const ai = () => ({ baseUrl, embeddings: { model: 'm' } });

describe('choosing where vectors are made', () => {
  const names = async (...args: Parameters<typeof embeddersFor>) => (await embeddersFor(...args)).map((e) => e.fingerprint);
  it('prefers the server and keeps the built-in model behind it', async () => {
    expect(await names({ ai: ai(), embeddingsSource: 'auto' }, async () => builtIn)).toEqual(['server:m:default', 'local:test']);
  });
  it('uses only the built-in model when asked, or when the server has no model', async () => {
    expect(await names({ ai: ai(), embeddingsSource: 'built-in' }, async () => builtIn)).toEqual(['local:test']);
    expect(await names({ ai: { baseUrl }, embeddingsSource: 'auto' }, async () => builtIn)).toEqual(['local:test']);
  });
  it('can do without the built-in model', async () => {
    expect(await names({ ai: ai(), embeddingsSource: 'server' }, async () => builtIn)).toEqual(['server:m:default']);
    expect(await names({ embeddingsSource: 'auto' }, async () => undefined)).toEqual([]);
  });
});

describe('ServerEmbedder', () => {
  it('sends long lists in batches and returns vectors of length 1', async () => {
    const vectors = await new ServerEmbedder(ai()).embed(Array.from({ length: 70 }, (_, i) => `t${i}`), 'document');
    expect(calls.map((c) => c.length)).toEqual([32, 32, 6]);
    expect(vectors).toHaveLength(70);
    expect(vectors[69]).toEqual([0.6, 0.8]);
  });
  it('falls back at once, names the index to search, and leaves a failing server alone', async () => {
    const list = [new ServerEmbedder(ai()), builtIn];
    expect((await embedQuery('a', list))?.fingerprint).toBe('server:m:default');
    up = false;
    expect(await embedQuery('b', list)).toEqual({ fingerprint: 'local:test', vector: [1, 0] });
    expect(await embedQuery('c', list)).toEqual({ fingerprint: 'local:test', vector: [1, 0] });
    expect(calls).toHaveLength(2);
  });
});
