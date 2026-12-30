import type { QueryPlan } from '@jellymind/contracts';
import type { Agent, Desk } from '@jellymind/agents/types';
import type { Card, Channel, ChannelDraft, Cue, Entry, HomeParts, Library, ListCard } from '@jellymind/app-logic';

/** Everything the window may ask the main process for. The window has no other way out. */
export type Status =
  /** `again`: there is a saved connection that can be tried once more. */
  | { phase: 'connect'; url: string; username?: string; problem?: string; again?: boolean; server?: FoundServer }
  | { phase: 'loading' }
  | { phase: 'ready'; user: string; server: string; version: string; readOnly: boolean; fromEnvironment: boolean; warnings: string[]; localChanges: number; remembered: boolean; hasApiKey: boolean }
  | { phase: 'error'; message: string };

/** A JellyMind server, and the Jellyfin server it says it belongs to. */
export interface FoundServer { url: string; jellyfin: { address: string; name: string } }
export interface ConnectOptions {
  url: string;
  /** Use the index of this one from the start. */
  server?: FoundServer;
  /** Nothing about the library is changed on the server. */
  readOnly: boolean;
  /** Kept in this device's keychain. Otherwise it lasts until the app closes. */
  remember: boolean;
  /** Lists the viewer's playlists, which a sign-in alone cannot. */
  apiKey?: string;
}
/** Without a password but with an API key, a read-only connection uses the key alone and signs in to nothing. */
export type ConnectRequest = ConnectOptions & { username: string; password: string };

export interface Person { name: string; role: string; photo?: string }
export interface Details {
  card: Card;
  people: Person[];
  studios: string[];
  audio: string[];
  subtitles: string[];
  quality: string;
  /** For a series, in order. */
  episodes: Card[];
  collections: ListCard[];
}

export interface Track { index: number; label: string }
export interface Playback {
  key: string;
  base: string;
  itemId: string;
  title: string;
  subtitle: string;
  duration: number;
  startAt: number;
  /** The window can play the file as it is, so nothing needs converting. */
  direct: boolean;
  audio: Track[];
  subtitles: Track[];
  intro?: { start: number; end: number };
  creditsAt?: number;
  next?: Card;
}

/** `why` is a short line for the viewer. */
export interface Match { card: Card; why?: string }
export interface SearchResult {
  titles: Match[];
  episodes: Match[];
  /** False when only words were matched, because no embeddings model is ready. */
  meaning: boolean;
}
/** What came of a prompt. */
export interface Answer extends SearchResult {
  plan: QueryPlan;
  /** Nothing is left for the language model to work out, or there is none. */
  sure: boolean;
  /** Something to start, once the viewer presses Enter. */
  start?: { card: Card; certain: boolean } | { list: string; title: string };
}
export interface IndexView {
  state: 'starting' | 'reading' | 'learning' | 'ready' | 'failed';
  items: number;
  /** Search by meaning and recommendations work. Episodes may still be on their way. */
  usable: boolean;
  /** Speech can be turned into text. */
  hears: boolean;
  /** How many of them the model in use has covered. */
  learned: number;
  /** Genres JellyMind added to titles. */
  matched: number;
  /** Titles the language model has matched to genres. Missing without one. */
  sorted?: { done: number; total: number };
  model?: string;
  /** Made where the index is, not on the AI server. */
  builtIn: boolean;
  /** How the queue at the AI server stands, where the index is. Missing without one. */
  queue?: { limit: number; waiting: number };
  /** The JellyMind server that holds the index. Without it, this computer does. */
  server?: string;
  /** Why that server cannot be used. */
  problem?: string;
}

/** The AI server chosen in Settings, or named by the settings files. */
export interface AiServer {
  url: string;
  /** The key itself never reaches the window. */
  hasKey: boolean;
  fromEnvironment: boolean;
  llm?: string;
  embeddings?: string;
  stt?: string;
}
/** Without a key, one already saved for the same address is used. */
export type AiChoice = Pick<AiServer, 'url' | 'llm' | 'embeddings' | 'stt'> & { key?: string };

export interface ChannelCard {
  channel: Channel;
  /** Movies and shows on it. */
  count: number;
  art: string[];
  /** Made from what the viewer is watching, and not kept. */
  automatic?: boolean;
  reason?: string;
  /** The one watched last. */
  current?: boolean;
  /** For everyone on the JellyMind server. */
  shared?: boolean;
  /** Made by another viewer, who alone may change it, or an administrator. */
  locked?: boolean;
}
/** Where an entry stands: which channel, and which time round. */
export interface OnChannel { id: string; round: number }
export interface ChannelPage extends ChannelCard {
  /** What plays, one after another, from where the viewer is on it. */
  lineup: Entry[];
  /** Every movie and show on it. */
  titles: { id: string; title: string }[];
}
export interface ChannelSearch {
  /** Channels that fit, best first, with the titles on them that fit best, and the genres of their rules that were asked for. */
  fits: { id: string; titles: string[]; genres: string[] }[];
  /** The best titles of the library for the same words, to make a channel from. */
  seeds: string[];
}

export interface Api {
  status(): Promise<Status>;
  /** Tries the configured or saved connection again. */
  retry(): Promise<void>;
  /** Asks a JellyMind server which Jellyfin server to sign in to. */
  findServer(url: string): Promise<FoundServer>;
  connect(request: ConnectRequest): Promise<void>;
  quickConnect(options: ConnectOptions): Promise<{ code: string }>;
  signOut(): Promise<void>;
  /** Adds an API key to a sign-in, or takes it away. */
  setApiKey(key: string | undefined): Promise<void>;
  library(): Promise<Library>;
  details(id: string): Promise<Details>;
  listItems(id: string): Promise<Card[]>;
  setFavourite(id: string, on: boolean): Promise<void>;
  setPlayed(id: string, on: boolean): Promise<void>;
  clearPosition(id: string): Promise<void>;
  /** Forgets that these movies and shows were watched or started. Answers how many were cleared. */
  clearHistory(ids: string[]): Promise<number>;
  clearLocalChanges(): Promise<void>;
  /**
   * Answers at once, without the language model. `before` is what a follow-up narrows down;
   * `plan` is a plan the viewer has changed by hand.
   */
  ask(text: string, options?: { before?: QueryPlan; plan?: QueryPlan }): Promise<Answer>;
  /** The language model's reading, which takes seconds. Undefined when it adds nothing. A newer question cancels it. */
  think(text: string, options?: { before?: QueryPlan }): Promise<Answer | undefined>;
  /** Asks the system for the microphone, the first time. */
  microphone(): Promise<void>;
  /** What was said. 16-bit samples, 16,000 a second. */
  hear(pcm: Uint8Array): Promise<string>;
  similar(id: string): Promise<Card[]>;
  /** Undefined until the library has been learned. */
  home(): Promise<HomeParts | undefined>;
  setHidden(id: string, on: boolean): Promise<void>;
  /** Stars, 1 to 5. Without them the rating is taken away. */
  setRating(id: string, stars?: number): Promise<void>;
  /** Puts a title in the Watch later queue, at the end unless told where, or takes it off. */
  setLater(id: string, on: boolean, place?: number): Promise<void>;
  channels(): Promise<ChannelCard[]>;
  /** By a name or a description. */
  findChannels(text: string): Promise<ChannelSearch>;
  /** Undefined when it is not there any more. With `entries` no more of what plays than that. */
  channel(id: string, options?: { entries?: number }): Promise<ChannelPage | undefined>;
  /** Changes the channel with that id, or makes one, and answers its id. `shared` is for everyone; without it that stays as it is. */
  saveChannel(channel: ChannelDraft, options?: { shared?: boolean }): Promise<string>;
  removeChannel(id: string): Promise<void>;
  index(): Promise<IndexView>;
  /** Moves to the index on a JellyMind server, or back to this computer's without an address. */
  useServer(url: string | undefined): Promise<void>;
  aiServer(): Promise<AiServer | undefined>;
  /** What the server offers. Nothing is saved. */
  aiModels(url: string, key?: string): Promise<string[]>;
  /** Undefined runs everything on this computer. */
  useAiServer(choice: AiChoice | undefined): Promise<void>;
  /** A similar movie, or an episode of a similar show, to start when this one is over. */
  after(id: string): Promise<Card | undefined>;
  play(id: string, options: { fromStart?: boolean; hevc: boolean; channel?: OnChannel }): Promise<Playback>;
  progress(key: string, position: number, event: 'start' | 'tick' | 'stop'): Promise<void>;
  /** Tasks and agents, for the console. */
  desk(): Promise<Desk>;
  /** Starts a job and answers the task's id. */
  startTask(text: string): Promise<string>;
  replyTask(id: string, text: string): Promise<void>;
  /** The only way a task's changes are carried out, apart from an agent that may do so alone. */
  approveTask(id: string): Promise<void>;
  /** Brings back the channels it deleted. */
  undoTask(id: string): Promise<void>;
  discardTask(id: string): Promise<void>;
  stopTask(id: string): Promise<void>;
  removeTask(id: string): Promise<void>;
  addAgent(taskId: string, options: Pick<Agent, 'when' | 'auto'>): Promise<string>;
  changeAgent(id: string, change: Partial<Pick<Agent, 'name' | 'when' | 'auto' | 'enabled'>>): Promise<void>;
  runAgent(id: string): Promise<void>;
  removeAgent(id: string): Promise<void>;
  onDesk(f: (desk: Desk) => void): () => void;
  onStatus(f: (status: Status) => void): () => void;
  onLibraryChanged(f: () => void): () => void;
  /** Themes changed or got better names. */
  onHomeChanged(f: () => void): () => void;
  onIndex(f: (index: IndexView) => void): () => void;
  onCues(f: (key: string, run: number, cues: Cue[]) => void): () => void;
}
export const CALLS = [
  'status', 'retry', 'findServer', 'connect', 'quickConnect', 'signOut', 'setApiKey', 'library', 'details', 'listItems', 'setFavourite', 'setPlayed',
  'clearPosition', 'clearHistory', 'clearLocalChanges', 'ask', 'think', 'microphone', 'hear', 'similar', 'home', 'setHidden', 'setRating', 'setLater', 'channels', 'findChannels', 'channel', 'saveChannel', 'removeChannel', 'index', 'useServer', 'aiServer', 'aiModels', 'useAiServer', 'after', 'play', 'progress',
  'desk', 'startTask', 'replyTask', 'approveTask', 'undoTask', 'discardTask', 'stopTask', 'removeTask', 'addAgent', 'changeAgent', 'runAgent', 'removeAgent',
] as const satisfies readonly (keyof Api)[];
