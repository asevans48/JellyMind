import type { AiConfig, EmbeddingsSource, QueryPlan } from '@jellymind/contracts';
import type { Found, Home, IndexItem, IndexStatus, PlanAnswer, Reading, Taste } from '@jellymind/core';

/** Between the main process and the process that holds the index and the model. */
export interface OpenOptions {
  /** The index file. It can always be rebuilt from the server. */
  path: string;
  /** The folder that has DuckDB's full-text extension. */
  vendor: string;
  /** The folder that has the built-in model, if it was shipped. */
  models: string;
  /** A Postgres to use instead of the file, and the viewer's own part of it. */
  database?: { url: string; schema: string } | undefined;
  ai: AiConfig | undefined;
  embeddingsSource: EmbeddingsSource;
}
export interface CoreCalls {
  open(options: OpenOptions): Promise<IndexStatus>;
  put(items: IndexItem[]): Promise<number>;
  settle(ids: string[]): Promise<void>;
  read(text: string, lists: string[]): Promise<Reading>;
  /** 16-bit samples, 16,000 a second. */
  hear(pcm: Uint8Array): Promise<string>;
  /** A newer call cancels the one before it. */
  plan(text: string, lists: string[]): Promise<QueryPlan | undefined>;
  find(plan: QueryPlan, options: { only?: string[] | undefined; not?: string[] | undefined }): Promise<PlanAnswer>;
  similar(id: string, limit: number): Promise<Found[]>;
  standouts(id: string, atLeast: number): Promise<{ id: string; score: number }[] | undefined>;
  home(taste: Taste): Promise<Home | undefined>;
  genres(): Promise<Record<string, string[]>>;
  close(): Promise<void>;
}
export interface Request { id: number; call: keyof CoreCalls; args: unknown[] }
export type Reply = { id: number; ok: unknown } | { id: number; problem: string } | { status: IndexStatus } | { themes: true };
