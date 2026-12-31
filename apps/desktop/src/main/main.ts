import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, powerMonitor, protocol, safeStorage, session, shell, systemPreferences, type IpcMainInvokeEvent } from 'electron';
import { Refusal, type Runner } from '@jellymind/agents';
import { LINEUP, RUNTIMES, settle, tasteOf, type ChannelDraft } from '@jellymind/app-logic';
import { channelSchema, ChannelIdSchema, loadConfig, MOST, QueryPlanSchema, type AppConfig, type JellyfinConfig } from '@jellymind/contracts';
import { JellyfinClient, JellyfinError } from '@jellymind/jellyfin';
import { z } from 'zod';
import { OpenAiCompatibleProvider } from '@jellymind/ai';
import type { AiChoice, AiServer, Api, IndexView, Status } from '../api.ts';
import { openDesk } from './desk.ts';
import { JsonFile } from './store-file.ts';
import { CoreHost, type Index } from './core-host.ts';
import { findFfmpeg } from './ffmpeg.ts';
import { Follower } from './follow.ts';
import { fingerprint, indexPages } from '@jellymind/sync';
import { afterTitle, ask, ChannelService, jellyfinBehind, keepAs, LibraryService, onDevice, ServerData, think, titlesFor, type Copy, type OnChannel } from '@jellymind/viewer';
import { MediaServer } from './media.ts';
import { openPlayback } from './playback.ts';
import { RemoteCore } from './remote-core.ts';

if (process.env['JELLYMIND_DATA_DIR']) app.setPath('userData', process.env['JELLYMIND_DATA_DIR']);
const data = (name: string) => join(app.getPath('userData'), name);

/** Shown to the viewer as they are. Anything else becomes a plain sentence without details. */
class Friendly extends Error {}
function explain(e: unknown): string {
  const err = e as { name?: string; message?: string; code?: string };
  const status = e instanceof JellyfinError ? e.status : undefined;
  if (e instanceof Friendly || e instanceof Refusal) return e.message;
  if (err.name === 'UnreviewedServerVersion' || err.name === 'ConfigError') return err.message ?? '';
  if (err.name === 'ReadOnlyViolation') return 'Read-only mode stopped that request';
  if (status === 401 || status === 403) return 'The server did not accept those details';
  if (status) return `The server answered with an error (${status})`;
  // macOS answers this way, at once, when it has not been told to allow the app.
  if (err.code === 'EHOSTUNREACH' && process.platform === 'darwin') {
    return 'The server could not be reached. If it is running, allow JellyMind in System Settings, under Privacy & Security, Local Network. Then quit and reopen JellyMind';
  }
  if (err.code) return 'The server could not be reached';
  return err.message ?? 'Something went wrong';
}

/** Whether the system keeps a key for the app. On a Linux desktop without a keyring Electron only offers one that is the same for everybody. */
const canKeepSecrets = () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');

interface Saved { url: string; userId: string; username: string; token: string; readOnly: boolean; /** Beside a sign-in, to list playlists. */ apiKey?: string }
const saved = {
  read(): Saved | undefined {
    try {
      return JSON.parse(safeStorage.decryptString(readFileSync(data('connection')))) as Saved;
    } catch {
      return undefined;
    }
  },
  write(s: Saved): void {
    // Without a keychain the connection lasts until the app closes, and no secret is written in the clear.
    if (!canKeepSecrets()) return;
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(data('connection'), safeStorage.encryptString(JSON.stringify(s)), { mode: 0o600 });
  },
  forget: () => rmSync(data('connection'), { force: true }),
};

type SavedAi = Omit<AiServer, 'hasKey' | 'fromEnvironment'> & { key?: string };
/** The AI server chosen in Settings, kept like the connection. */
const savedAi = {
  now: undefined as SavedAi | undefined,
  read(): SavedAi | undefined {
    try {
      this.now ??= JSON.parse(safeStorage.decryptString(readFileSync(data('ai-server')))) as SavedAi;
    } catch {
      // None was saved.
    }
    return this.now;
  },
  write(s: SavedAi | undefined): void {
    this.now = s;
    if (!s) rmSync(data('ai-server'), { force: true });
    else if (canKeepSecrets()) writeFileSync(data('ai-server'), safeStorage.encryptString(JSON.stringify(s)), { mode: 0o600 });
  },
};

/** The JellyMind server chosen in Settings. Not a secret: the sign-in it gets is the one saved above. */
const chosen = {
  read(): string | undefined {
    try {
      return z.object({ server: Url.optional() }).parse(JSON.parse(readFileSync(data('index.json'), 'utf8'))).server;
    } catch {
      return undefined;
    }
  },
  write: (server: string | undefined) => writeFileSync(data('index.json'), JSON.stringify({ server })),
};

function deviceId(): string {
  try {
    return readFileSync(data('device-id'), 'utf8');
  } catch {
    const id = randomUUID();
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(data('device-id'), id);
    return id;
  }
}

/** For a task: what it could not reach or was refused, in the words of the console. */
function explainTask(e: unknown): string {
  if (e instanceof JellyfinError && (e.status === 401 || e.status === 403)) return 'Your account on the server may not change that list';
  if ((e as { name?: string }).name === 'AiError') return 'The AI server did not give a usable answer. Try again, or put it more simply';
  return explain(e);
}

let window: BrowserWindow | undefined;
const send = (channel: string, ...args: unknown[]) => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
};

interface Connected {
  client: JellyfinClient;
  library: LibraryService;
  media: MediaServer;
  core: Index;
  desk: Runner;
  channels: ChannelService;
  /** Opens the index on a JellyMind server, or on this computer. */
  openIndex(server: string | undefined): Index;
  /** Moves what belongs to the viewer to that server, or back to the files on this computer. */
  keepOn(server: string | undefined): Promise<void>;
  tryServer(server: string): Promise<void>;
  playing: Map<string, { itemId: string; duration: number; channel?: OnChannel | undefined; /** The channel could not keep its place. */ lost?: unknown }>;
  /** Missing when the connection comes from the settings files. */
  saved?: (Saved & { remembered: boolean }) | undefined;
  stop(): void;
}
let connected: Connected | undefined;
let status: Status = { phase: 'loading' };
const setStatus = (s: Status) => {
  status = s.phase === 'connect' && !canKeepSecrets() ? { ...s, forgets: true } : s;
  send('status', status);
};
// For the end-to-end checks, which can reach the main process. The window cannot.
Object.assign(globalThis, { jellymindRequests: () => connected?.client.log ?? [], jellymindConversions: () => connected?.media.conversions ?? [] });
const live = (): Connected => {
  if (!connected) throw new Friendly('Not connected to a server');
  return connected;
};

const makeClient = (config: JellyfinConfig) =>
  new JellyfinClient(config, { deviceId: deviceId(), deviceName: 'JellyMind desktop', version: app.getVersion() });

/** Files that are in the packaged app, and in the repository while developing. */
const shipped = (name: string) => join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '../..'), name);
/** The settings files win, then the AI server chosen in Settings. Without either everything runs on this machine. */
function aiSettings(): Pick<AppConfig, 'ai' | 'embeddingsSource' | 'databaseUrl' | 'serverUrl'> {
  try {
    const config = loadConfig({ JELLYMIND_JELLYFIN_URL: 'http://unused', ...process.env });
    return config.ai ? config : { ...config, ai: chosenAi() };
  } catch {
    return { embeddingsSource: 'auto', ai: chosenAi() };
  }
}
function chosenAi(): AppConfig['ai'] {
  const s = savedAi.read();
  return s && {
    baseUrl: s.url, ...(s.key ? { apiKey: s.key } : {}), ...(s.llm ? { llm: { model: s.llm } } : {}),
    ...(s.embeddings ? { embeddings: { model: s.embeddings } } : {}), ...(s.stt ? { stt: { model: s.stt } } : {}),
  };
}
/** A key is only ever sent to the address it was given for. */
const keyFor = (url: string, key: string | undefined) => key ?? (savedAi.read()?.url === url ? savedAi.read()?.key : undefined);

/** How often a JellyMind server is asked what other devices changed. */
const KEPT_EVERY_MS = 60_000;

async function begin(client: JellyfinClient, username: string, fromEnvironment: boolean, warnings: string[], kept?: Connected['saved']): Promise<void> {
  // Details that are wrong are found out here, while the form is still on the screen.
  const { version, userId } = await client.connect();
  const info = await client.serverInfo();
  setStatus({ phase: 'loading' });
  const who = createHash('sha256').update(`${client.baseUrl} ${userId}`).digest('hex').slice(0, 16);
  // Jellyfin itself is only ever asked through the client that checks each request.
  const other = (server: string) => {
    if (new URL(server).host === new URL(client.baseUrl).host) throw new Friendly('That is the Jellyfin server. A JellyMind server has an address of its own.');
    return server;
  };
  const signedIn = { token: client.accessToken, userId };
  const every = Number(process.env['JELLYMIND_CHECK_SECONDS']);
  const files = onDevice((name) => new JsonFile(data(`${name}-${who}.json`)));
  const library = new LibraryService(client, files);
  const channels = new ChannelService(library, files.channels, async (id, atLeast) => {
    const { core } = live();
    return core.view().usable ? core.standouts(id, atLeast) : undefined;
  }, async (text) => {
    const { core } = live();
    return core.view().usable ? titlesFor(core, text, library.titles()) : undefined;
  });
  let remote: ServerData | undefined;
  let stopped = false;
  const keepOn = async (server: string | undefined) => {
    remote?.close();
    const at = server && createHash('sha256').update(other(server)).digest('hex').slice(0, 8);
    const mine = (remote = server ? new ServerData({ ask: keepAs(server, signedIn), local: files, file: new JsonFile<Copy>(data(`server-${at}-${who}.json`)) }) : undefined);
    library.use(mine ?? files);
    channels.use((mine ?? files).channels);
    // Without an answer the copy from last time is shown.
    await mine?.refresh().catch(() => {});
    if (remote !== mine || stopped) return mine?.close();
    mine?.watch((what) => void (async () => {
      if (what === 'lists') await library.reloadLists();
      if (connected?.library === library) send('library-changed');
    })().catch(() => {}), every > 0 ? every * 1000 : KEPT_EVERY_MS);
  };
  const { databaseUrl, serverUrl } = aiSettings();
  await keepOn(serverUrl ?? chosen.read());
  try {
    await library.load();
  } catch (e) {
    remote?.close();
    throw e;
  }
  const media = await new MediaServer(client, () => findFfmpeg(shipped, process.env['JELLYMIND_FFMPEG']), (key, run, cues) => send('cues', key, run, cues)).start();

  const follower = new Follower({
    fingerprint: () => fingerprint(client),
    read: async (titles) => {
      await library.load();
      if (connected?.library !== library) return;
      send('library-changed');
      if (!titles) return;
      await connected.core.sync();
      // Agents that wait for new titles look once those can be found.
      if (connected?.library === library) connected.desk.tick({ library: true });
    },
    ...(every > 0 ? { everyMs: every * 1000 } : {}),
  });
  let listened = false;
  const unwatch = client.watch({
    onLibraryChanged: () => follower.changed(true), onUserDataChanged: () => follower.changed(false),
    onStatus: (s) => {
      if (s !== 'open') return;
      // Changes made while the connection was down were not told.
      if (listened) follower.changed(true);
      listened = true;
    },
  });
  const woke = () => follower.changed(true);
  powerMonitor.on('resume', woke);
  // Coming back to the app is when what another device did should show.
  const looked = () => remote?.look();
  app.on('browser-window-focus', looked);
  connected?.stop();
  let known = 0;
  let next = 0;
  let later: NodeJS.Timeout | undefined;
  /** Shows new genres soon, but does not redraw everything for each title. */
  const readGenres = () => {
    const c = connected;
    const count = c?.core.view().matched ?? 0;
    if (later || !c || c.library !== library || count === known) return;
    later = setTimeout(() => {
      later = undefined;
      next = Date.now() + 15_000;
      if (connected !== c) return;
      c.core.genres().then((matched) => {
        known = count;
        if (library.setMatched(matched)) send('library-changed');
      }, () => {});
    }, Math.max(0, next - Date.now()));
  };
  const changed = (view: IndexView) => {
    send('index', view);
    if (view.state === 'ready' || view.state === 'learning') readGenres();
  };
  const tryServer = async (server: string) => {
    await new RemoteCore(other(server), signedIn).check();
    await keepAs(server, signedIn)('GET', 'mine');
  };
  const openIndex = (server: string | undefined): Index => server ? new RemoteCore(other(server), signedIn, changed) : new CoreHost(join(import.meta.dirname, 'worker.js'), {
    // One index per server and viewer, so it never holds a title this viewer may not see.
    path: data(`index-${who}.duckdb`), vendor: shipped('vendor'), models: shipped('models'), ai: aiSettings().ai, embeddingsSource: aiSettings().embeddingsSource,
    ...(databaseUrl ? { database: { url: databaseUrl, schema: `jellymind_${who}` } } : {}),
  }, () => indexPages(client, library.indexed.libraries, library.indexed.collections), changed, () => send('home-changed'));
  const desk = openDesk({
    library, channels, file: new JsonFile(data(`tasks-${who}.json`)), explain: explainTask,
    mind: () => live().core,
    llm: () => {
      const { ai } = aiSettings();
      return ai?.llm && new OpenAiCompatibleProvider(ai, { timeoutMs: 120_000 });
    },
    changed: () => connected?.desk === desk && send('desk', desk.view()),
    listsChanged: () => send('library-changed'),
  });
  const clock = setInterval(() => desk.tick(), 5 * 60_000);
  const first = setTimeout(() => desk.tick(), 60_000);
  connected = {
    desk, channels, client, library, media, core: openIndex(serverUrl ?? chosen.read()), openIndex, keepOn, tryServer, playing: new Map(), saved: kept,
    stop: () => {
      stopped = true;
      remote?.close();
      app.off('browser-window-focus', looked);
      follower.close();
      powerMonitor.off('resume', woke);
      clearTimeout(first);
      clearTimeout(later);
      clearInterval(clock);
      desk.close();
      unwatch();
      media.stop();
      void connected?.core.close();
    },
  };
  const ready = () =>
    setStatus({
      phase: 'ready', user: username, server: info.ServerName ?? 'Jellyfin', version, readOnly: client.mode.readOnly,
      fromEnvironment, warnings, localChanges: library.localChanges, remembered: kept?.remembered ?? false,
      // A key that is the whole connection is not one that can be taken away.
      hasApiKey: fromEnvironment || !!kept?.apiKey || client.usesApiKey,
    });
  ready();
}

/** Settings from the environment win, then the connection saved on this device. */
async function startup(): Promise<void> {
  let url = '';
  try {
    if (process.env['JELLYMIND_JELLYFIN_URL']) {
      const { jellyfin, warnings } = loadConfig(process.env);
      url = jellyfin.url;
      if (jellyfin.apiKey) return await begin(makeClient(jellyfin), jellyfin.username ?? 'You', true, warnings);
    }
    const s = saved.read();
    if (s && (!url || s.url === url)) {
      url = s.url;
      const client = makeClient({ url: s.url, userId: s.userId, username: s.username, readOnly: s.readOnly, apiKey: s.token, allowTranscode: false, allowSignIn: false });
      // Without playlists is better than not at all, so a key that no longer works is not a reason to stop.
      const warnings = s.apiKey ? (await client.useApiKey(s.apiKey).catch(() => false)) ? [] : ['The server did not accept the saved API key, so your playlists are missing. You can change it below.'] : [];
      return await begin(client, s.username, false, warnings, { ...s, remembered: true });
    }
    setStatus({ phase: 'connect', url });
  } catch (e) {
    if (url && process.env['JELLYMIND_JELLYFIN_API_KEY']) setStatus({ phase: 'error', message: explain(e) });
    else setStatus({ phase: 'connect', url, ...(saved.read() ? { again: true, username: saved.read()?.username ?? '' } : {}), problem: explain(e) });
  }
}

const Url = z.string().trim().transform((u) => (u.includes('://') ? u : `http://${u}`)).pipe(z.url({ protocol: /^https?$/ })).transform((u) => u.replace(/\/+$/, ''));
const Key = z.string().trim().max(500).optional().transform((k) => k || undefined);
const Model = z.string().max(200).optional().transform((m) => m || undefined);
const AiChosen = z.object({ url: z.string(), key: Key, llm: Model, embeddings: Model, stt: Model }) satisfies z.ZodType<AiChoice, unknown>;
const aiAddress = (address: unknown): string => {
  const url = Url.safeParse(address);
  // A password in the address would be shown in Settings.
  if (!url.success || new URL(url.data).username) throw new Friendly('That is not a web address');
  return url.data;
};
/** Closes the index in use and opens the one that the settings now ask for. */
function moveIndex(c: Connected, server: string | undefined): void {
  const old = c.core;
  c.core = c.openIndex(server);
  void old.close();
  send('index', c.core.view());
}
const Id = z.string().regex(/^[0-9a-f-]{32,36}$/i);
const Text = z.string().trim().min(1).max(500);
const Server = z.object({ url: Url, jellyfin: z.object({ address: Url, name: z.string().max(200) }) });
const ConnectOptionsSchema = z.object({ url: Url, server: Server.optional(), readOnly: z.boolean(), remember: z.boolean(), apiKey: Key });
const Connect = ConnectOptionsSchema.extend({ username: Text, password: z.string().max(500) });
type Options = z.output<typeof ConnectOptionsSchema>;
const signInConfig = ({ url, readOnly }: Options): JellyfinConfig => {
  // A server the environment marks read-only is never signed in to, whatever the window asks.
  const env = process.env['JELLYMIND_JELLYFIN_URL'] ? loadConfig(process.env).jellyfin : undefined;
  if (env?.readOnly && new URL(env.url).host === new URL(url).host) {
    throw new Friendly('This server is set to read-only in your settings files, so JellyMind will not sign in to it. Leave the password empty and use an API key.');
  }
  return { url, readOnly, allowTranscode: false, allowSignIn: true };
};

async function listWith(client: JellyfinClient, key: string | undefined): Promise<void> {
  if (!(await client.useApiKey(key))) throw new Friendly('The server did not accept that API key');
}
/** A JellyMind server only accepts the sign-ins of its own Jellyfin server, so another one at that address is found out before signing in. */
async function isBehind(client: JellyfinClient, server: Options['server']): Promise<void> {
  if (!server) return;
  const { id } = await jellyfinBehind(server.url);
  if ((await client.serverInfo()).Id !== id) throw new Friendly('At that address is another Jellyfin server than the one your JellyMind server uses. Its settings name the address');
}
/** Opens the library and keeps the connection, if asked to. The password is never kept. */
async function finish(client: JellyfinClient, username: string, o: Options, extra?: string): Promise<void> {
  const now: Saved = { url: client.baseUrl, userId: client.userId, username, token: client.accessToken, readOnly: o.readOnly, ...(extra ? { apiKey: extra } : {}) };
  const before = chosen.read();
  if (o.server) chosen.write(o.server.url);
  try {
    await begin(client, username, false, [], { ...now, remembered: o.remember && canKeepSecrets() });
  } catch (e) {
    if (o.server) chosen.write(before);
    throw e;
  }
  if (o.remember) saved.write(now);
  else saved.forget();
}
/** A client for signing in, once the server and the API key are known to be good, so a mistake leaves no session behind. */
async function readyToSignIn(o: Options): Promise<JellyfinClient> {
  const client = makeClient(signInConfig(o));
  await client.checkVersion();
  await isBehind(client, o.server);
  await listWith(client, o.apiKey);
  return client;
}

const ChannelSchema = channelSchema(z.custom<number>((v) => RUNTIMES.includes(v as number))) satisfies z.ZodType<ChannelDraft, unknown>;
const TaskId = z.uuid();
const GenreName = z.string().min(1).max(MOST.genreName);
const AgentChange = z.object({ name: z.string().trim().max(100).optional(), when: z.enum(['manual', 'daily', 'library']).optional(), auto: z.boolean().optional(), enabled: z.boolean().optional() });
const Prompt = z.string().trim().max(500);
const AskOptions = z.object({ before: QueryPlanSchema.optional(), plan: QueryPlanSchema.optional() });

let quick = 0;
type Handlers = { [K in Exclude<keyof Api, `on${string}`>]: (...args: unknown[]) => ReturnType<Api[K]> };
const handlers: Handlers = {
  status: async () => (status.phase === 'ready' ? { ...status, localChanges: connected?.library.localChanges ?? 0 } : status),
  retry: () => startup(),
  findServer: async (input) => {
    const parsed = Url.safeParse(input);
    if (!parsed.success || new URL(parsed.data).username) throw new Friendly('That is not a web address');
    const url = parsed.data;
    const { address, name } = await jellyfinBehind(url);
    return { url, jellyfin: { address: address.replace(/\/+$/, ''), name } };
  },
  connect: async (input) => {
    const parsed = Connect.safeParse(input);
    if (!parsed.success) throw new Friendly('Fill in the server address and your username');
    const r = parsed.data;
    try {
      if (r.readOnly && !r.password && r.apiKey) {
        const client = makeClient({ url: r.url, username: r.username, apiKey: r.apiKey, readOnly: true, allowTranscode: false, allowSignIn: false });
        await client.connect();
        await isBehind(client, r.server);
        await finish(client, r.username, r);
      } else {
        const client = await readyToSignIn(r);
        await client.signIn(r.username, r.password);
        await finish(client, client.username ?? r.username, r, r.apiKey);
      }
    } catch (e) {
      // The form was replaced by the loading screen, so what it said is given to the next one.
      if (status.phase !== 'connect') setStatus({ phase: 'connect', url: r.url, username: r.username, problem: explain(e), ...(r.server ? { server: r.server } : {}) });
      throw e;
    }
  },
  quickConnect: async (input) => {
    const parsed = ConnectOptionsSchema.safeParse(input);
    if (!parsed.success) throw new Friendly('Fill in the server address first');
    const o = parsed.data;
    const client = await readyToSignIn(o);
    const { code, secret } = await client.quickConnectStart();
    const mine = ++quick;
    void (async () => {
      for (let i = 0; i < 150; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        if (mine !== quick) return;
        if (!(await client.quickConnectApproved(secret))) continue;
        await client.quickConnectFinish(secret);
        return finish(client, client.username ?? 'You', o, o.apiKey);
      }
    })().catch((e: unknown) => setStatus({ phase: 'connect', url: o.url, problem: explain(e), ...(o.server ? { server: o.server } : {}) }));
    return { code };
  },
  setApiKey: async (input) => {
    const key = Key.parse(input);
    const c = live();
    if (!c.saved) throw new Friendly('This connection comes from your settings files');
    await listWith(c.client, key);
    const { remembered, apiKey: _, ...rest } = c.saved;
    c.saved = { ...rest, remembered, ...(key ? { apiKey: key } : {}) };
    if (remembered) saved.write({ ...rest, ...(key ? { apiKey: key } : {}) });
    await c.library.load();
    if (status.phase === 'ready') setStatus({ ...status, hasApiKey: !!key });
    send('library-changed');
  },
  desk: async () => live().desk.view(),
  startTask: async (text) => live().desk.start(Prompt.parse(text)),
  replyTask: async (id, text) => live().desk.reply(TaskId.parse(id), Prompt.parse(text)),
  approveTask: async (id) => live().desk.approve(TaskId.parse(id)),
  undoTask: async (id) => live().desk.undo(TaskId.parse(id)),
  discardTask: async (id) => live().desk.discard(TaskId.parse(id)),
  stopTask: async (id) => live().desk.stop(TaskId.parse(id)),
  removeTask: async (id) => live().desk.remove(TaskId.parse(id)),
  addAgent: async (id, options) => live().desk.addAgent(TaskId.parse(id), AgentChange.required({ when: true, auto: true }).parse(options)),
  changeAgent: async (id, change) => {
    const { name, when, auto, enabled } = AgentChange.parse(change);
    live().desk.changeAgent(TaskId.parse(id), { ...(name ? { name } : {}), ...(when ? { when } : {}), ...(auto === undefined ? {} : { auto }), ...(enabled === undefined ? {} : { enabled }) });
  },
  runAgent: async (id) => live().desk.runAgent(TaskId.parse(id)),
  removeAgent: async (id) => live().desk.removeAgent(TaskId.parse(id)),
  signOut: async () => {
    quick++;
    connected?.stop();
    connected = undefined;
    saved.forget();
    setStatus({ phase: 'connect', url: '' });
  },
  library: () => live().library.view(),
  details: (id) => live().library.details(Id.parse(id)),
  listItems: (id) => live().library.listItems(Id.parse(id)),
  setFavourite: (id, on) => live().library.setFavourite(Id.parse(id), on === true),
  setPlayed: (id, on) => live().library.setPlayed(Id.parse(id), on === true),
  clearPosition: (id) => live().library.clearPosition(Id.parse(id)),
  clearHistory: (ids) => live().library.clearHistory(z.array(Id).min(1).max(20_000).parse(ids)),
  clearLocalChanges: async () => live().library.clearLocalChanges(),
  ask: async (text, options) => {
    const { core, library } = live();
    const { before, plan } = AskOptions.parse(options ?? {});
    return ask(core, library, Prompt.parse(text), { before, plan });
  },
  think: async (text, options) => {
    const { core, library } = live();
    const { before } = AskOptions.parse(options ?? {});
    return think(core, library, Prompt.parse(text), before);
  },
  microphone: async () => {
    if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) {
      throw new Friendly('JellyMind may not use the microphone. Allow it in System Settings, under Privacy & Security');
    }
  },
  hear: async (pcm) => live().core.hear(z.instanceof(Uint8Array).refine((b) => b.length <= 2_000_000 && b.length % 2 === 0).parse(pcm)),
  similar: async (id) => {
    const { core, library } = live();
    const ids = (await core.similar(Id.parse(id), 14)).map((f) => f.id);
    return [...(await library.cards(ids)).values()];
  },
  home: async () => {
    const { core, library } = live();
    if (!core.view().usable) return undefined;
    return core.home(tasteOf(await library.view(), Date.now()));
  },
  setHidden: (id, on) => live().library.setHidden(Id.parse(id), on === true),
  setRating: (id, stars) => live().library.setRating(Id.parse(id), z.int().min(1).max(5).optional().parse(stars)),
  setGenre: (id, genre, on) => live().library.setGenre(Id.parse(id), GenreName.parse(genre), on === true),
  setGenres: (id, change) => live().library.setGenres(Id.parse(id), z.object({ added: GenreName.array().max(MOST.genres), removed: GenreName.array().max(MOST.genres) }).optional().parse(change)),
  clearGenres: () => live().library.clearGenres(),
  setLater: (id, on, place) => live().library.setLater(Id.parse(id), on === true, z.int().min(0).optional().parse(place)),
  channels: () => live().channels.list(),
  channel: (id, options) => live().channels.page(ChannelIdSchema.parse(id), z.object({ entries: z.int().min(1).max(LINEUP).optional() }).optional().parse(options)?.entries),
  findChannels: (text) => live().channels.search(Prompt.min(1).parse(text)),
  saveChannel: async (channel, options) => {
    const parsed = ChannelSchema.safeParse(channel);
    if (!parsed.success) throw new Friendly('A channel needs a name, and at least one title or rules');
    return live().channels.save(parsed.data, z.object({ shared: z.boolean().optional() }).optional().parse(options)?.shared);
  },
  removeChannel: async (id) => live().channels.remove(Id.parse(id)),
  index: async () => live().core.view(),
  useServer: async (input) => {
    if (aiSettings().serverUrl) throw new Friendly('The JellyMind server comes from your settings files');
    const url = Url.optional().safeParse(input || undefined);
    if (!url.success) throw new Friendly('That is not a web address');
    const c = live();
    if (url.data) {
      try {
        await c.tryServer(url.data);
      } catch (e) {
        throw e instanceof Friendly ? e : new Friendly((e as Error).name === 'Error' ? (e as Error).message : 'That server could not be reached');
      }
    }
    chosen.write(url.data);
    moveIndex(c, url.data);
    await c.keepOn(url.data);
    await c.library.reloadLists();
    send('library-changed');
  },
  aiServer: async () => {
    const { ai } = aiSettings();
    return ai && {
      url: ai.baseUrl, hasKey: !!ai.apiKey, fromEnvironment: !!process.env['JELLYMIND_AI_BASE_URL'],
      ...(ai.llm ? { llm: ai.llm.model } : {}), ...(ai.embeddings ? { embeddings: ai.embeddings.model } : {}), ...(ai.stt ? { stt: ai.stt.model } : {}),
    };
  },
  aiModels: async (address, key) => {
    const url = aiAddress(address);
    const apiKey = keyFor(url, Key.parse(key));
    try {
      return (await new OpenAiCompatibleProvider({ baseUrl: url, ...(apiKey ? { apiKey } : {}) }, { timeoutMs: 10_000 }).listModels()).toSorted();
    } catch (e) {
      const code = (e as { status?: number }).status;
      throw new Friendly(code === 401 || code === 403 ? 'The AI server did not accept that key' : code ? 'That address does not offer a list of models' : 'The AI server could not be reached');
    }
  },
  useAiServer: async (choice) => {
    if (process.env['JELLYMIND_AI_BASE_URL']) throw new Friendly('The AI server comes from your settings files');
    if (choice) {
      const { key, ...rest } = AiChosen.parse(choice);
      const url = aiAddress(rest.url);
      const kept = keyFor(url, key);
      savedAi.write({ ...rest, url, ...(kept ? { key: kept } : {}) });
    } else savedAi.write(undefined);
    moveIndex(live(), aiSettings().serverUrl ?? chosen.read());
  },
  after: (id) => {
    const { core, library } = live();
    return afterTitle(library, async (about) => (await core.similar(about, 40)).map((f) => f.id), Id.parse(id));
  },
  play: async (id, options) => {
    const { client, library, media, playing } = live();
    const o = z.object({ fromStart: z.boolean().optional(), hevc: z.boolean(), channel: z.object({ id: ChannelIdSchema, round: z.int().min(0) }).optional() }).parse(options);
    const p = await openPlayback(client, library, media, Id.parse(id), { hevc: o.hevc, ...(o.fromStart ? { fromStart: true } : {}) });
    playing.set(p.key, { itemId: p.itemId, duration: p.duration, channel: o.channel });
    return p;
  },
  progress: async (key, position, event) => {
    const { library, media, playing, channels } = live();
    const p = playing.get(z.string().parse(key));
    if (!p) return;
    const e = z.enum(['start', 'tick', 'stop']).parse(event);
    if (e === 'stop') {
      playing.delete(String(key));
      media.close(String(key));
    }
    const at = z.number().min(0).parse(position);
    if (e === 'start' && p.channel) channels.started(p.channel, p.itemId).catch((lost: unknown) => (p.lost = lost));
    const news = await library.record(p.itemId, at, p.duration, e);
    if (e === 'stop' && p.channel && settle(at, p.duration).played) await channels.finished(p.channel.id, p.itemId);
    if (news || (e === 'stop' && p.channel)) send('library-changed');
    // No reason to stop a film, so it is said once that is over.
    if (e === 'stop' && p.lost) throw p.lost;
  },
};

protocol.registerSchemesAsPrivileged([{ scheme: 'jm', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src jm:; media-src http://127.0.0.1:*; base-uri 'none'; form-action 'none'";
const artwork = new Map<string, { type: string; body: ArrayBuffer }>();

/** jm://app is the window's own files. jm://art is artwork, fetched here after passing the guard. */
async function serve(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.host === 'app') {
    const root = join(import.meta.dirname, 'renderer');
    const file = normalize(join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root)) return new Response(null, { status: 404 });
    try {
      const type = TYPES[extname(file)] ?? 'application/octet-stream';
      return new Response(await readFile(file), { headers: { 'Content-Type': type, 'Content-Security-Policy': CSP } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
  const [, id = '', type = '', tag = ''] = url.pathname.split('/');
  const width = [300, 500, 800, 1920].find((w) => w >= Number(url.searchParams.get('w'))) ?? 1920;
  const at = connected?.client.imageUrlFor(id, type, decodeURIComponent(tag), width);
  if (url.host !== 'art' || !connected || !at) return new Response(null, { status: 404 });
  let image = artwork.get(at);
  if (!image) {
    connected.client.assertAllowed('GET', at);
    const r = await fetch(at, { redirect: 'error' }).catch(() => undefined);
    const kind = r?.headers.get('content-type') ?? '';
    if (!r?.ok || !kind.startsWith('image/')) return new Response(null, { status: 404 });
    image = { type: kind, body: await r.arrayBuffer() };
    artwork.set(at, image);
    const oldest = artwork.keys().next().value;
    if (artwork.size > 600 && oldest) artwork.delete(oldest);
  }
  return new Response(image.body, { headers: { 'Content-Type': image.type, 'Cache-Control': 'max-age=86400' } });
}

function createMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'editMenu' },
    { role: 'viewMenu', submenu: [...(app.isPackaged ? [] : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }]), { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: app.isPackaged ? [{ label: 'Licences', click: () => void shell.openPath(shipped('licences/licences.txt')) }] : [] },
  ]));
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 600, backgroundColor: '#0A0C10', title: 'JellyMind',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 26 },
    // The other systems take the picture from the program itself.
    ...(process.platform === 'linux' && app.isPackaged ? { icon: shipped('icon.png') } : {}),
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  void window.loadURL('jm://app/');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('quit', () => connected?.stop());
  void app.whenReady().then(() => {
    protocol.handle('jm', serve);
    // The window may load its own files, artwork and the loopback player. It never talks to a server itself.
    session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => {
      const media = connected?.media.base;
      done({ cancel: !(url.startsWith('jm://') || url.startsWith('devtools://') || (media && url.startsWith(`${media}/`))) });
    });
    session.defaultSession.setPermissionRequestHandler((_, permission, done, details) => {
      const sound = permission === 'media' && 'mediaTypes' in details && details.mediaTypes?.every((t) => t === 'audio') === true;
      done(permission === 'fullscreen' || sound);
    });
    for (const [name, handler] of Object.entries(handlers) as [string, (...a: unknown[]) => Promise<unknown>][]) {
      ipcMain.handle(name, async (event: IpcMainInvokeEvent, ...args) => {
        if (!event.senderFrame?.url.startsWith('jm://app/')) throw new Error('Unknown sender');
        try {
          return { ok: await handler(...args) };
        } catch (e) {
          return { problem: explain(e) };
        }
      });
    }
    createMenu();
    createWindow();
    void startup();
  });
}
