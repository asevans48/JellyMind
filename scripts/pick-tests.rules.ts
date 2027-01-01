/**
 * What `pick-tests.ts` cannot work out from the code. One line each, with its reason.
 *
 * A pattern is a file, a folder when it ends in "/", a beginning when it ends in "*", or an ending when it starts with "*".
 * In each table the first line that fits a file is used, so the narrow ones stand above the wide ones.
 * A file that no line fits makes the script pick everything and name the file. `scripts/test/pick-tests.test.ts` fails
 * when something in the repository has no line here, or a line has nothing left to describe.
 */
export type Part = 'signed-in' | 'read-only' | 'endings' | 'channels' | 'updates' | 'remote' | 'voice' | 'screen-reader';
/**
 * everything  the full round
 * build       the types, the lint, the desktop build and the installer
 * installer   the types, the lint and the installer
 * live        the types, the lint and the run against the real library
 * code        the types and the lint, and nothing else
 * nothing     nothing at all
 */
export type Effect = 'everything' | 'build' | 'installer' | 'live' | 'code' | 'nothing';
type Row<T> = readonly [pattern: string, what: T, why: string];

/** Files that belong to no package, or that no test of their package reads. */
export const FILES: readonly Row<Effect>[] = [
  ['docs/', 'nothing', 'documents and design notes, which no test reads'],
  ['*.md', 'nothing', 'a document, which no test reads'],
  ['package.json', 'everything', 'the versions and commands of the whole repository'],
  ['pnpm-lock.yaml', 'everything', 'the versions of all that is installed'],
  ['pnpm-workspace.yaml', 'everything', 'which packages there are, and how they are installed'],
  ['.node-version', 'everything', 'the Node that runs all of it'],
  ['tsconfig.json', 'everything', 'how all code is read'],
  ['vitest.config.ts', 'everything', 'which tests there are'],
  ['.oxlintrc.json', 'everything', 'the rules for all code'],
  ['.github/', 'everything', 'what CI runs, which should be what is run here'],
  ['.gitignore', 'everything', 'decides which new files this script gets to see'],
  ['.gitattributes', 'everything', 'the line ends of every file'],
  ['scripts/pick-tests*', 'everything', 'this script and its rules, whose own choice cannot be trusted while they change'],
  ['.dockerignore', 'nothing', 'only for the server image, which CI builds'],
  ['apps/server/Dockerfile', 'nothing', 'only for the server image, which CI builds'],
  ['.env.example', 'nothing', 'a sample to copy, which no program reads'],
  ['.claude/', 'nothing', 'settings for an assistant, which no program here reads'],
  ['apps/desktop/licence.ts', 'build', 'collects the licences while building'],
  ['apps/desktop/package.ts', 'installer', 'makes the installer'],
  ['apps/desktop/shipping.ts', 'build', 'what goes into the installer of each system, and where the app looks for its ffmpeg'],
  ['apps/desktop/installer.iss', 'installer', 'makes the Windows installer, on Windows only'],
  ['apps/desktop/licences/', 'installer', 'copied into the installer only'],
  ['apps/desktop/icon/', 'installer', 'drawn into the installer only'],
  ['scripts/build-ffmpeg*', 'installer', 'makes the ffmpeg that goes into the installer. The app in development uses the one on the machine'],
  ['scripts/with-env.sh', 'live', 'starts the run against the real library'],
  ['scripts/load-env.sh', 'live', 'reads the settings for the run against the real library'],
  ['scripts/env-*', 'code', 'checks the settings of this machine by hand; no test runs it'],
  ['scripts/secrets-*', 'code', 'prepares the credentials by hand; no test runs it'],
  ['scripts/ai-capacity.ts', 'code', 'measures the AI server by hand; no test runs it'],
  ['scripts/fetch-model.ts', 'code', 'downloads the models once; no test runs it'],
  ['scripts/fetch-onnxruntime.ts', 'code', 'downloads what an Intel Mac needs once; no test runs it'],
  ['spikes/', 'code', 'trials, run by hand; nothing that ships uses them'],
  ['evals/', 'code', 'scores on the real library, run by hand; no test runs them'],
];

const ALL: readonly Part[] = ['signed-in', 'read-only', 'endings', 'channels', 'updates', 'remote', 'voice', 'screen-reader'];
/** Parts that look something up in the index. "endings" asks it for similar titles, but has shared genres to fall back on. */
const INDEX: readonly Part[] = ['signed-in', 'read-only', 'channels', 'updates', 'remote'];
/** Parts in which something is played. */
const PLAYS: readonly Part[] = ['signed-in', 'read-only', 'endings', 'channels', 'voice'];

/**
 * Which end-to-end parts check a file of the desktop app or of a package. A part is named when its steps check what the
 * file does, and not when it only passes through on its way, as every part does through the sign-in form.
 */
export const PARTS: readonly Row<readonly Part[]>[] = [
  // The window
  ['apps/desktop/src/renderer/channels.tsx', ['channels', 'remote', 'screen-reader'], 'the channels, the guide and the editor; "remote" shares a channel. The console borrows one line of words from it, which "channels" shows'],
  ['apps/desktop/src/renderer/title-genres.tsx', ['read-only', 'remote', 'screen-reader'], 'genres changed by hand: on this device, on the JellyMind server, and the names of the controls'],
  ['apps/desktop/src/renderer/console.tsx', ['signed-in', 'read-only', 'channels', 'screen-reader'], 'tasks that make a playlist, a list on this device, a channel'],
  ['apps/desktop/src/renderer/connect.tsx', ['signed-in', 'read-only', 'remote', 'screen-reader'], 'each way to sign in, and what is said when it fails'],
  ['apps/desktop/src/renderer/prompt.tsx', ['signed-in', 'read-only', 'remote', 'voice', 'screen-reader'], 'the search box, its chips, longer requests and spoken ones'],
  ['apps/desktop/src/renderer/player.tsx', [...PLAYS, 'screen-reader'], 'the parts that play something, and the one that reads the names of its controls'],
  ['apps/desktop/src/renderer/voice.tsx', ['read-only', 'voice', 'screen-reader'], 'speaking, and when its sounds are played; and typing to the player, which shares its keys and its line of text'],
  ['apps/desktop/src/renderer/sounds.ts', ['voice', 'screen-reader'], 'the sounds of the microphone: that they are played, and that they are not taken for speech'],
  ['apps/desktop/src/renderer/public/microphone.js', ['voice'], 'takes the sound from the microphone'],
  ['apps/desktop/src/renderer/focus.ts', ['read-only', 'channels', 'screen-reader'], 'arrow keys on the shelves and in the guide, and where the focus goes when a page changes'],
  ['apps/desktop/src/renderer/announce.tsx', ['screen-reader'], 'what is said to a screen reader and shown nowhere'],
  ['apps/desktop/src/renderer/pages.tsx', ALL, 'nearly every screen, and pieces that the channels screen borrows'],
  ['apps/desktop/src/renderer/app.tsx', ALL, 'holds every screen'],
  ['apps/desktop/src/renderer/cards.tsx', ALL, 'the cards on every screen'],
  ['apps/desktop/src/renderer/store.tsx', ALL, 'what every screen reads'],
  ['apps/desktop/src/renderer/bridge.ts', ALL, 'every call from the window to the main process'],
  ['apps/desktop/src/renderer/style.css', ALL, 'every screen; the parts click where things are'],
  ['apps/desktop/src/renderer/icons.tsx', ALL, 'the buttons on every screen'],
  ['apps/desktop/src/renderer/index.*', ALL, 'starts the window'],
  ['apps/desktop/src/renderer/env.d.ts', ALL, 'types for the whole window'],
  // The main process
  ['apps/desktop/src/main/channel-job.ts', ['channels'], 'works out a channel asked for in the console'],
  ['apps/desktop/src/main/desk.ts', ['signed-in', 'read-only', 'channels'], 'carries out what the console is asked'],
  ['apps/desktop/src/main/follow.ts', ['updates'], 'notices changes on the server'],
  ['apps/desktop/src/main/media.ts', PLAYS, 'the parts that play something'],
  ['apps/desktop/src/main/playback.ts', PLAYS, 'the parts that play something'],
  ['apps/desktop/src/main/ffmpeg.ts', PLAYS, 'finds what converts the videos that are played'],
  ['apps/desktop/src/main/remote-core.ts', ['remote'], 'only used with a JellyMind server'],
  ['apps/desktop/src/main/main.ts', ALL, 'starts the app and answers every call'],
  ['apps/desktop/src/main/runtime.ts', ['read-only'], 'says why the index does not start on Windows'],
  ['apps/desktop/src/main/core-host.ts', ALL, 'starts the index, the search model and the speech model'],
  ['apps/desktop/src/main/store-file.ts', ALL, 'every file the app keeps'],
  ['apps/desktop/src/worker/', ALL, 'the process with the index and the models'],
  ['apps/desktop/src/api.ts', ALL, 'every call from the window to the main process'],
  ['apps/desktop/src/preload.ts', ALL, 'every call from the window to the main process'],
  ['apps/desktop/build.ts', ALL, 'builds what the parts drive'],
  ['apps/desktop/package.json', ALL, 'what the app is built from'],
  // The packages. Each needs a line for all of it, last.
  ['packages/app-logic/src/channels.ts', ['channels', 'remote'], 'only the channels use it'],
  ['packages/app-logic/src/audience.ts', ['channels'], 'only used to keep a channel to one kind of viewer'],
  ['packages/app-logic/src/wish.ts', ['signed-in', 'read-only', 'channels'], 'reads what a task in the console asks for'],
  ['packages/app-logic/src/control.ts', ['read-only', 'voice'], 'commands to the player, typed and spoken'],
  ['packages/app-logic/src/listening.ts', ['voice'], 'hears when somebody stops talking'],
  ['packages/app-logic/src/subtitles.ts', ['signed-in', 'read-only'], 'the two parts that turn subtitles on'],
  ['packages/app-logic/src/taste.ts', ['read-only', 'channels', 'remote'], 'recommended rows, and channels made from what is watched'],
  ['packages/app-logic/', ALL, 'every screen'],
  ['packages/ai/src/speech*', ['voice'], 'only for speaking'],
  ['packages/ai/src/beside.ts', ['remote'], 'only the server runs its models this way'],
  ['packages/ai/src/model-thread.ts', ['remote'], 'only the server runs its models this way'],
  ['packages/ai/', [...INDEX, 'voice'], 'the search model, the speech model and the AI server'],
  ['packages/core/src/hearing.ts', ['voice'], 'only for speaking'],
  ['packages/core/', [...INDEX, 'voice'], 'the index, and how a request is read'],
  ['packages/store/', INDEX, 'the index'],
  ['packages/store-duckdb/', INDEX, 'the index, in the app and on the server'],
  ['packages/store-postgres/', ['remote'], 'no part uses a Postgres database. This one starts both programs that have the code in them'],
  ['packages/agents/src/outcome.ts', ['signed-in', 'read-only', 'channels', 'screen-reader'], 'what is said of a task, on its own page and on every other'],
  ['packages/agents/', ['signed-in', 'read-only', 'channels'], 'tasks in the console'],
  ['packages/contracts/', ALL, 'the settings, and what every process sends to another'],
  ['packages/jellyfin/', ALL, 'every request to Jellyfin'],
  ['packages/sync/', INDEX, 'fills the index and notices changes'],
  ['packages/viewer/src/channel-store.ts', ['channels', 'remote'], 'keeps the channels; "remote" takes them over'],
  ['packages/viewer/src/prompt.ts', ['signed-in', 'read-only', 'channels', 'remote', 'voice'], 'answers searches, tasks, "find a channel" and spoken requests'],
  ['packages/viewer/src/channels.ts', ['channels', 'remote'], 'what is on a channel; "remote" keeps them on the server'],
  ['packages/viewer/src/watch-later.ts', ['signed-in', 'read-only', 'remote'], 'the queue: with the server keeping the marks, on this device, and on the JellyMind server'],
  ['packages/viewer/src/local-lists.ts', ['read-only'], 'lists kept on this device'],
  ['packages/viewer/src/overlay.ts', ['read-only', 'endings', 'channels', 'remote'], 'marks kept on this device: every part that watches or saves in read-only mode'],
  ['packages/viewer/src/server-data.ts', ['remote'], 'only used with a JellyMind server'],
  ['packages/viewer/src/after.ts', ['endings'], 'what starts after a title is over, when nothing is queued'],
  ['packages/viewer/src/playing.ts', PLAYS, 'the parts that play something'],
  ['packages/viewer/src/ask.ts', ['remote'], 'only used with a JellyMind server'],
  ['packages/viewer/src/remote-index.ts', ['remote'], 'only used with a JellyMind server'],
  ['packages/viewer/', ALL, 'the titles on every screen, and marks, lists, the queue and channels together'],
  ['packages/jellyfin-mock/', ALL, 'the Jellyfin that every part talks to'],
  ['apps/server/', ['remote'], 'the only part with a JellyMind server'],
  ['apps/vega/', [], 'the Fire TV app, which has checks of its own and is no part of the desktop app'],
];

/** Changes that the short load test cannot notice, though the server is built from them. The start test still runs. */
export const NOT_UNDER_LOAD: readonly (readonly [pattern: string, why: string])[] = [
  ['packages/store-postgres/', 'the load test keeps its index in DuckDB, except with several processes, for which this line does not count'],
  ['apps/server/src/manage.ts', 'only for installing, restoring and stopping by hand'],
  ['apps/server/src/task.ts', 'only for the startup task on Windows'],
  ['packages/ai/src/speech*', 'nobody speaks in the load test'],
  ['packages/core/src/hearing.ts', 'nobody speaks in the load test'],
];

/** Changes to what is sent to Jellyfin, which should be tried on the real one. */
export const LIVE: readonly (readonly [pattern: string, why: string])[] = [
  ['packages/jellyfin/', 'the Jellyfin client and what it is allowed to send'],
  ['packages/sync/', 'reads the library from Jellyfin'],
  ['packages/contracts/src/config.ts', 'reads the address and whether the server may be changed'],
  ['apps/desktop/src/main/main.ts', 'signs in to Jellyfin and holds the client'],
  ['packages/viewer/src/library.ts', 'reads titles from Jellyfin, and sends marks and lists'],
  ['apps/desktop/src/main/media.ts', 'reads the video from Jellyfin'],
  ['apps/desktop/src/main/playback.ts', 'asks Jellyfin how to play a title, and reports progress'],
  ['packages/viewer/src/playing.ts', 'asks Jellyfin about a title that is to be played'],
  ['apps/desktop/src/main/follow.ts', 'decides how often Jellyfin is asked'],
];
/** Changes to what `survey.ts` counts. */
export const SURVEY: readonly (readonly [pattern: string, why: string])[] = [
  ['packages/jellyfin/', 'the Jellyfin client, and what a Fire TV can play'],
];

/** Roughly how long each takes, in seconds, on the Mac it was written on, while that was busy with other things. */
export const SECONDS = {
  types: 1, lint: 1, tv: 2, start: 16, load: 51, several: 85, severalLoad: 75, build: 2,
  part: { 'signed-in': 25, 'read-only': 20, endings: 45, channels: 25, updates: 22, remote: 22, voice: 25, 'screen-reader': 25 } as Record<string, number>,
  /** The slowest folders. Folders are tested side by side, so the longest one counts and not the sum. */
  tests: { 'packages/ai': 17, 'packages/store-postgres': 17, 'packages/store-duckdb': 15, 'apps/server': 16, 'apps/desktop': 13, 'apps/vega': 6, 'packages/core': 7 } as Record<string, number>,
};
