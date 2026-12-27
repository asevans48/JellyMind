import { readFileSync } from 'node:fs';

/** The Jellyfin OpenAPI spec, pinned to the server version the policy was reviewed against. */
export const SPEC_VERSION = '12.4.0';

export interface SpecParameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
}
export interface SpecOperation {
  parameters?: SpecParameter[];
  requestBody?: { required?: boolean; content: Record<string, { schema?: object }> };
  responses: Record<string, { content?: Record<string, { schema?: object }> }>;
}
export interface Spec {
  info: { version: string };
  paths: Record<string, Record<string, SpecOperation>>;
  components: { schemas: Record<string, object> };
}

let cached: Spec | undefined;
export function loadSpec(): Spec {
  cached ??= JSON.parse(
    readFileSync(new URL(`../spec/jellyfin-openapi-${SPEC_VERSION}.json`, import.meta.url), 'utf8'),
  ) as Spec;
  return cached;
}
