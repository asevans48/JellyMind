import { z } from 'zod';

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true'));

const httpUrl = z
  .url({ protocol: /^https?$/ })
  .refine((u) => !new URL(u).username && !new URL(u).password, 'must not contain credentials')
  .transform((u) => u.replace(/\/+$/, ''));

const EnvSchema = z.object({
  JELLYMIND_JELLYFIN_URL: httpUrl,
  JELLYMIND_JELLYFIN_API_KEY: z.string().optional(),
  JELLYMIND_JELLYFIN_USERNAME: z.string().optional(),
  JELLYMIND_JELLYFIN_USER_ID: z.string().optional(),
  JELLYMIND_JELLYFIN_PASSWORD: z.string().optional(),
  // Anything other than a deliberate "false" keeps the server read-only.
  JELLYMIND_JELLYFIN_READ_ONLY: flag(true),
  JELLYMIND_JELLYFIN_ALLOW_TRANSCODE: flag(false),
  JELLYMIND_JELLYFIN_ALLOW_SIGN_IN: flag(false),
  JELLYMIND_AI_BASE_URL: httpUrl.optional(),
  JELLYMIND_AI_API_KEY: z.string().optional(),
  JELLYMIND_AI_MAX_PARALLEL: z.coerce.number().int().min(1).optional(),
  JELLYMIND_EMBEDDINGS_SOURCE: z.enum(['auto', 'built-in', 'server']).default('auto'),
  JELLYMIND_EMBEDDINGS_MODEL: z.string().optional(),
  JELLYMIND_EMBEDDINGS_DIMENSIONS: z.coerce.number().int().positive().optional(),
  JELLYMIND_LLM_MODEL: z.string().optional(),
  JELLYMIND_STT_MODEL: z.string().optional(),
  JELLYMIND_DATABASE_URL: z.string().regex(/^postgres(?:ql)?:\/\/\S+$/).optional(),
  JELLYMIND_SERVER_URL: httpUrl.optional(),
});

export interface JellyfinConfig {
  url: string;
  apiKey?: string;
  username?: string;
  userId?: string;
  password?: string;
  readOnly: boolean;
  allowTranscode: boolean;
  allowSignIn: boolean;
}

export interface AiConfig {
  baseUrl: string;
  apiKey?: string;
  embeddings?: { model: string; dimensions?: number };
  llm?: { model: string };
  stt?: { model: string };
  /** How many requests each of its models gets at once. Without it that is found out. */
  maxParallel?: number | undefined;
}

/** auto: the AI server when it has a model, with the built-in model kept ready behind it. */
export type EmbeddingsSource = 'auto' | 'built-in' | 'server';

export interface AppConfig {
  jellyfin: JellyfinConfig;
  ai?: AiConfig;
  embeddingsSource: EmbeddingsSource;
  /** Postgres for the index. Holds a password. Without it the index is a file. */
  databaseUrl?: string | undefined;
  /** A JellyMind server that holds the index, for apps. */
  serverUrl?: string | undefined;
  /** Problems worth showing. Never contains a credential. */
  warnings: string[];
}

export class ConfigError extends Error {
  override name = 'ConfigError';
  /** Names of settings, so that each can be explained where it is set. */
  readonly missing: string[];
  readonly invalid: string[];
  constructor(message: string, { missing = [], invalid = [] }: { missing?: string[]; invalid?: string[] } = {}) {
    super(message);
    this.missing = missing;
    this.invalid = invalid;
  }
}

/** Every setting `loadConfig` knows. */
export const CONFIG_KEYS: readonly string[] = Object.keys(EnvSchema.shape);

const JELLYFIN_ID = /^[0-9a-f]{32}$/i;

/** Build the configuration from environment variables. Error text names keys, never values. */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const present = Object.fromEntries(
    Object.keys(EnvSchema.shape).flatMap((k) => (env[k] ? [[k, env[k]]] : [])),
  );
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new ConfigError(`Missing or invalid settings: ${keys.join(', ')}`, { missing: keys.filter((k) => !(k in present)), invalid: keys.filter((k) => k in present) });
  }
  const e = parsed.data;
  const warnings: string[] = [];

  let userId = e.JELLYMIND_JELLYFIN_USER_ID?.replaceAll('-', '').toLowerCase();
  if (userId && !JELLYFIN_ID.test(userId)) {
    if (!e.JELLYMIND_JELLYFIN_USERNAME) {
      throw new ConfigError('JELLYMIND_JELLYFIN_USER_ID is not a Jellyfin id, and no username is set');
    }
    warnings.push('JELLYMIND_JELLYFIN_USER_ID is not a Jellyfin id; using the username instead');
    userId = undefined;
  }

  if (e.JELLYMIND_EMBEDDINGS_SOURCE === 'server' && !(e.JELLYMIND_AI_BASE_URL && e.JELLYMIND_EMBEDDINGS_MODEL)) {
    throw new ConfigError('JELLYMIND_EMBEDDINGS_SOURCE is server, but no AI server with an embeddings model is set');
  }

  return {
    databaseUrl: e.JELLYMIND_DATABASE_URL,
    serverUrl: e.JELLYMIND_SERVER_URL,
    embeddingsSource: e.JELLYMIND_EMBEDDINGS_SOURCE,
    jellyfin: {
      url: e.JELLYMIND_JELLYFIN_URL,
      apiKey: e.JELLYMIND_JELLYFIN_API_KEY,
      username: e.JELLYMIND_JELLYFIN_USERNAME,
      userId,
      // The password is dropped unless sign-in was deliberately allowed.
      password: e.JELLYMIND_JELLYFIN_ALLOW_SIGN_IN ? e.JELLYMIND_JELLYFIN_PASSWORD : undefined,
      readOnly: e.JELLYMIND_JELLYFIN_READ_ONLY,
      allowTranscode: e.JELLYMIND_JELLYFIN_ALLOW_TRANSCODE,
      allowSignIn: e.JELLYMIND_JELLYFIN_ALLOW_SIGN_IN,
    },
    ai: e.JELLYMIND_AI_BASE_URL
      ? {
          baseUrl: e.JELLYMIND_AI_BASE_URL,
          apiKey: e.JELLYMIND_AI_API_KEY,
          maxParallel: e.JELLYMIND_AI_MAX_PARALLEL,
          embeddings: e.JELLYMIND_EMBEDDINGS_MODEL
            ? { model: e.JELLYMIND_EMBEDDINGS_MODEL, dimensions: e.JELLYMIND_EMBEDDINGS_DIMENSIONS }
            : undefined,
          llm: e.JELLYMIND_LLM_MODEL ? { model: e.JELLYMIND_LLM_MODEL } : undefined,
          stt: e.JELLYMIND_STT_MODEL ? { model: e.JELLYMIND_STT_MODEL } : undefined,
        }
      : undefined,
    warnings,
  };
}
