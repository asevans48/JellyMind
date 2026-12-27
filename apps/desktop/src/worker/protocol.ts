import type { AiConfig, EmbeddingsSource } from '@jellymind/contracts';
import type { Core, Found, Home, IndexItem, IndexStatus, SearchAnswer, Taste } from '@jellymind/core';

/** Between the main process and the process that holds the index and the model. */
export interface OpenOptions {
  /** The index file. It can always be rebuilt from the server. */
  path: string;
  /** The folder that has DuckDB's full-text extension. */
  vendor: string;
  /** The folder that has the built-in model, if it was shipped. */
  models: string;
  ai: AiConfig | undefined;
  embeddingsSource: EmbeddingsSource;
}
export interface CoreCalls {
  open(options: OpenOptions): Promise<IndexStatus>;
  put(items: IndexItem[]): Promise<number>;
  settle(ids: string[]): Promise<void>;
  search(text: string, options: Omit<NonNullable<Parameters<Core['search']>[1]>, 'signal'>): Promise<SearchAnswer>;
  similar(id: string, limit: number): Promise<Found[]>;
  home(taste: Taste): Promise<Home | undefined>;
  close(): Promise<void>;
}
export interface Request { id: number; call: keyof CoreCalls; args: unknown[] }
export type Reply = { id: number; ok: unknown } | { id: number; problem: string } | { status: IndexStatus } | { themes: true };
