import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EOL, homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ROLES, type Role } from './shift.ts';
import { type AppConfig, CONFIG_KEYS, ConfigError, loadConfig } from '@jellymind/contracts';

type Env = Record<string, string | undefined>;
const root = join(import.meta.dirname, '../../..');

/** These go in secrets.env, and everything else in settings.env. */
const SECRETS = new Set([
  'JELLYMIND_JELLYFIN_API_KEY', 'JELLYMIND_JELLYFIN_USERNAME', 'JELLYMIND_JELLYFIN_USER_ID', 'JELLYMIND_JELLYFIN_PASSWORD', 'JELLYMIND_AI_API_KEY', 'JELLYMIND_DATABASE_URL',
]);
const OWN_KEYS = [
  'JELLYMIND_SERVER_HOST', 'JELLYMIND_SERVER_PORT', 'JELLYMIND_INDEX_FILE', 'JELLYMIND_JELLYFIN_PUBLIC_URL', 'JELLYMIND_SERVER_ROLE',
  'JELLYMIND_COPY_EVERY_HOURS', 'JELLYMIND_COPIES_KEPT', 'JELLYMIND_COPIES_FOLDER',
];

/** What is wrong, one line for each setting. Names settings and files, never values. */
export class SettingsError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/** Where the server's settings are unless it is told. A folder of the user alone, on each system. */
export function defaultSettingsFile(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const folder = platform === 'win32' ? join(env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local'), 'JellyMindServer')
    : platform === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'JellyMindServer')
    : join(env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'jellymind-server');
  return join(folder, 'settings.env');
}

/** Notepad and PowerShell may write a mark at the start, or two bytes a letter. */
function textIn(file: string): string {
  const bytes = readFileSync(file);
  return (bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8')).replace(/^\uFEFF/, '');
}
/** NAME=value lines, by the rules of scripts/load-env.sh: a value is taken as it is, without spaces around it or one pair of quotes. */
export function parseSettings(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const [, key, raw] = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line) ?? [];
    if (!key || raw === undefined) continue;
    const value = raw.trim().replace(/^(["'])(.*)\1$/, '$2');
    if (value) found[key] = value;
  }
  return found;
}

export interface Read {
  /** The settings file, and the one with secrets beside it. Missing when everything comes from the environment. */
  file?: string | undefined;
  secrets?: string | undefined;
  values: Env;
  warnings: string[];
}
/**
 * The files are used when one is named, or when the environment names no Jellyfin server. What the environment sets
 * wins over the files, as it does with scripts/load-env.sh.
 */
export function readSettings(env: Env, named?: string): Read {
  if (!named && env['JELLYMIND_JELLYFIN_URL']) return { values: env, warnings: [] };
  const file = resolve(named ?? defaultSettingsFile(env));
  if (!existsSync(file)) throw new SettingsError([`There is no settings file at ${file}. "node ${join('apps', 'server', 'src', 'manage.ts')} setup" makes one to fill in`]);
  const secrets = join(dirname(file), 'secrets.env');
  const plain = parseSettings(textIn(file));
  const secret = existsSync(secrets) ? parseSettings(textIn(secrets)) : {};
  const known = new Set([...CONFIG_KEYS, ...OWN_KEYS]);
  const warnings = [
    ...Object.keys({ ...plain, ...secret }).filter((k) => !known.has(k)).map((k) => `${k} is not a setting of JellyMind, so it does nothing. Is it spelled right?`),
    ...Object.keys(plain).filter((k) => SECRETS.has(k)).map((k) => `${k} belongs in ${secrets}, not in settings.env`),
  ];
  const set = Object.fromEntries(Object.entries(env).filter(([, v]) => v));
  return { file, secrets, values: { ...plain, ...secret, ...set }, warnings };
}

/** Relative paths in a settings file start at its folder. */
const pathOf = (read: Read, value: string) => (isAbsolute(value) || value === ':memory:' ? value : resolve(read.file ? dirname(read.file) : '.', value));
/** Where the database and its copies are. Needs no other setting to be right. */
export function pathsIn(read: Read): { index: string; copies: string } {
  const { JELLYMIND_INDEX_FILE: index, JELLYMIND_COPIES_FOLDER: copies } = read.values;
  const file = index ? pathOf(read, index) : read.file ? join(dirname(read.file), 'jellymind.duckdb') : join(root, 'data', 'jellymind.duckdb');
  return { index: file, copies: copies ? pathOf(read, copies) : join(dirname(file), 'copies') };
}

export interface ServerSettings {
  config: AppConfig;
  host: string;
  port: number;
  role: Role;
  index: string;
  /** Without a schedule when copies are off. */
  copies: { folder: string; everyHours: number; keep: number };
  /** Jellyfin's address as apps reach it, when that is set. */
  jellyfinForApps?: string | undefined;
  /** Holds the settings, the log, and what `manage.ts stop` needs. */
  folder?: string | undefined;
  warnings: string[];
}
export function settingsFrom(read: Read): ServerSettings {
  const { values } = read;
  const missing: string[] = [];
  const invalid: string[] = [];
  const others: string[] = [];
  let config: AppConfig | undefined;
  try {
    config = loadConfig(values);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    missing.push(...e.missing);
    invalid.push(...e.invalid);
    if (!e.missing.length && !e.invalid.length) others.push(e.message);
  }
  const number = (key: string, fallback: number, fits: (n: number) => boolean): number => {
    const n = values[key] ? Number(values[key]) : fallback;
    if (!fits(n)) invalid.push(key);
    return n;
  };
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  const port = number('JELLYMIND_SERVER_PORT', 8765, (n) => whole(n) && n <= 65_535);
  const everyHours = number('JELLYMIND_COPY_EVERY_HOURS', 24, (n) => n >= 0 && n <= 24 * 365);
  const keep = number('JELLYMIND_COPIES_KEPT', 7, whole);
  const forApps = values['JELLYMIND_JELLYFIN_PUBLIC_URL'];
  let jellyfinForApps: string | undefined;
  if (forApps) {
    const url = URL.canParse(forApps) ? new URL(forApps) : undefined;
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) invalid.push('JELLYMIND_JELLYFIN_PUBLIC_URL');
    else jellyfinForApps = forApps.replace(/\/+$/, '');
  }
  if (!values['JELLYMIND_JELLYFIN_API_KEY']) missing.push('JELLYMIND_JELLYFIN_API_KEY');
  if (!values['JELLYMIND_JELLYFIN_USERNAME'] && !values['JELLYMIND_JELLYFIN_USER_ID']) missing.push('JELLYMIND_JELLYFIN_USERNAME');
  const where = (key: string) => (read.file ? ` in ${SECRETS.has(key) ? read.secrets : read.file}` : '');
  const asked = values['JELLYMIND_SERVER_ROLE'] || 'both';
  const role = ROLES.find((r) => r === asked);
  const [here, there] = [where('JELLYMIND_SERVER_ROLE'), where('JELLYMIND_DATABASE_URL') || ' in the environment'];
  if (!role) others.push(`JELLYMIND_SERVER_ROLE has to be api, worker or both. Correct it${here}`);
  else if (role !== 'both' && !values['JELLYMIND_DATABASE_URL']) {
    others.push(`JELLYMIND_SERVER_ROLE is ${role}, and several processes can only share a Postgres database. Set JELLYMIND_DATABASE_URL${there}, or take the role away${here} for one process that does everything`);
  }
  const problems = [
    ...missing.map((k) => `${k} is missing. Set it${where(k) || ' in the environment'}`),
    ...invalid.map((k) => `${k} is not in the expected form. Correct it${where(k)}`),
    ...others,
  ];
  if (problems.length || !config || !role) throw new SettingsError(problems);
  const { index, copies } = pathsIn(read);
  return {
    config, host: values['JELLYMIND_SERVER_HOST'] || '127.0.0.1', port, role, index, copies: { folder: copies, everyHours, keep }, jellyfinForApps,
    folder: read.file && dirname(read.file), warnings: [...read.warnings, ...config.warnings],
  };
}

const SETTINGS = `# Settings of the JellyMind server: one NAME=value on each line. Restart the server after a change.
# Keys and passwords do not belong here but in secrets.env, beside this file.

# Jellyfin, as this computer reaches it.
JELLYMIND_JELLYFIN_URL=http://127.0.0.1:8096
# Jellyfin, as TVs and other computers reach it, such as http://media-box:8096
# Empty: when Jellyfin is on this computer, apps use the address they reached JellyMind at, with Jellyfin's port.
JELLYMIND_JELLYFIN_PUBLIC_URL=

# 0.0.0.0 lets other devices reach JellyMind. 127.0.0.1 is for this computer alone.
JELLYMIND_SERVER_HOST=0.0.0.0
JELLYMIND_SERVER_PORT=8765

# A server for language models, if you have one, and the model to use. Optional.
JELLYMIND_AI_BASE_URL=
JELLYMIND_LLM_MODEL=

# A copy of the database is made this often, and this many are kept. 0 makes none.
JELLYMIND_COPY_EVERY_HOURS=24
JELLYMIND_COPIES_KEPT=7
# Empty: the folder "copies" beside the database. Another disk is safer.
JELLYMIND_COPIES_FOLDER=
`;
const SECRET_SETTINGS = `# Keep this file to yourself.
# An API key from Jellyfin: Dashboard, API Keys. The server reads the library with it, and changes nothing.
JELLYMIND_JELLYFIN_API_KEY=
# The Jellyfin user whose libraries are read. Take one who sees everything.
JELLYMIND_JELLYFIN_USERNAME=
# Only when the server for language models asks for one.
JELLYMIND_AI_API_KEY=
`;
/** Makes both files to fill in. A file that is there already stays as it is. */
export function writeTemplates(file: string): { file: string; made: boolean }[] {
  mkdirSync(dirname(file), { recursive: true });
  return [[file, SETTINGS], [join(dirname(file), 'secrets.env'), SECRET_SETTINGS]].map(([path = '', text = '']) => {
    if (existsSync(path)) return { file: path, made: false };
    writeFileSync(path, text.replaceAll('\n', EOL), { mode: 0o600, flag: 'wx' });
    return { file: path, made: true };
  });
}
