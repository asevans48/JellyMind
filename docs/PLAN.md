# JellyMind — build plan

Status: Phase 0 built (section 6.1). Phase 1 built and checked on macOS (section 6.2). Phase 2 started: built-in embeddings model (section 4.9) · 2026-12-26

JellyMind is a Jellyfin client where the prompt is the main way in. You type or say what you want
("that heist movie with the twist ending", "something short and funny we haven't seen", "next
episode of Severance") and the app finds it, explains why it matched, and plays it. Desktop ships
first; mobile and Fire TV follow.

## 1. The one decision everything else hangs on

The search index, embeddings and prompt handling live in a headless service, **JellyMind Core**,
not in the UI. Every client talks to Core over the same HTTP API.

- On desktop, Core runs inside the app (no setup, DuckDB file on disk). This is "same box".
- For remote use, the same Core runs as a container next to Jellyfin or anywhere else, backed by
  DuckDB or Postgres.
- Mobile and Fire TV are thin clients of a remote Core. A Fire TV stick cannot sensibly run an
  indexer, hold a Postgres password, or keep an embeddings API key.

This is what makes the later platforms cheap: they need a prompt box, result rendering and a
player. Everything hard is already built and tested on desktop.

```
 Desktop (Electron)        Mobile (React Native)      Fire TV (RN tvos / Vega)
 ┌──────────────────┐      ┌──────────────────┐       ┌──────────────────┐
 │ UI + player      │      │ UI + player      │       │ UI + player      │
 │ ┌──────────────┐ │      └────────┬─────────┘       └────────┬─────────┘
 │ │ Core         │ │               │   Core API (HTTP + SSE)  │
 │ │ (embedded)   │ │               ▼                          ▼
 │ └──────┬───────┘ │      ┌──────────────────────────────────────────┐
 └────────┼─────────┘      │ JellyMind Core (remote, Docker)          │
          │                │ sync · embed · hybrid search · planner   │
          ▼                │ · STT proxy                              │
   DuckDB file             └───┬───────────┬───────────┬──────────────┘
                               ▼           ▼           ▼
                        DuckDB/Postgres  Embeddings  LLM / STT
                                           API       (optional)

 Every client also talks to Jellyfin directly for browsing, playback and progress reporting.
```

## 2. Stack

| Piece | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One language across Core and four client targets. Jellyfin's official SDK is TypeScript. |
| Repo | pnpm workspaces | Shared packages between Core and all apps. Node runs the TypeScript directly, so there is no build step to cache; Turborepo is added only if one appears. |
| Checks | `tsc`, oxlint, vitest | typescript-eslint does not support TypeScript 7 yet. |
| Dependencies | Releases must be at least 3 days old | Enforced by pnpm, to avoid freshly published bad releases. |
| Desktop shell | Electron + React + Vite | Core runs in-process in Node (no sidecar, no second language). Bundled Chromium gives the same media behaviour on macOS, Windows and Linux; system webviews differ by OS, and the Linux one is weak for video. Cost: a larger download than Tauri. |
| Mobile | React Native (Expo) | Shares every non-UI package with desktop. |
| Fire TV | React Native: `react-native-tvos` for Fire OS, Vega SDK for Vega OS | Amazon states all future Fire TV Sticks run Vega OS, whose apps are React Native and which cannot run Android APKs. Existing sticks run Fire OS (Android). React Native is the only UI stack that reaches both. This is the main reason not to pick Flutter. |
| Core HTTP | Node LTS + Hono (or Fastify) | Small, runs the same embedded and standalone. |
| DuckDB | `@duckdb/node-api`, `fts` extension | Embedded store, zero setup. |
| Postgres | `pg`, built-in full text search, `pgvector`, `pg_trgm` | Remote store. |
| Jellyfin | `@jellyfin/sdk` 1.0.x | Targets Jellyfin 12.x, generated from the OpenAPI spec. |
| Contracts | zod schemas in a shared package | One definition for API payloads and the query plan, used by Core and clients. |

Stores get hand-written SQL behind one interface, not an ORM: the full text and vector SQL differ
too much between DuckDB and Postgres for an abstraction layer to help.

### Repo layout

```
apps/
  desktop/          Electron + React
  mobile/           Expo (Phase 8)
  tv/               react-native-tvos, Fire OS (after Vega, if wanted)
  vega/             Vega SDK, Vega OS (Phase 9, first)
  server/           standalone Core entry point + Dockerfile
packages/
  contracts/        zod schemas: Core API, QueryPlan, config
  core/             sync, embedding pipeline, hybrid search, planner, STT proxy, HTTP routes
  store/            SearchStore interface + conformance test suite
  store-duckdb/
  store-postgres/
  jellyfin/         thin wrapper over @jellyfin/sdk: auth, items, playback, reporting
  agents/           jobs for the console: list drafts, reading a job, tasks and agents
  ai/               AI server client, the built-in embeddings model, and the fake provider for tests
  jellyfin-mock/    mock Jellyfin server for everything that writes (section 3.3)
  client/           typed client for the Core API
  app-logic/        shared, no platform code: home rows, filters, local search, watch state, subtitle reader
  viewer/           shared by the apps: a viewer's library read from Jellyfin, and what is kept for them
spikes/             Phase 0 experiments, rerunnable
eval/               golden queries and relevance/intent harness
docs/
  PLAN.md           this file
  design/           design plan and DESIGN.md design system
```

## 3. Jellyfin integration

Checked against the stable OpenAPI spec, which is at 12.4.0
(`https://api.jellyfin.org/openapi/jellyfin-openapi-stable.json`).

| Need | Endpoint |
|---|---|
| Find and identify server | `GET /System/Info/Public` |
| Password login | `POST /Users/AuthenticateByName` (`Username`, `Pw`) returns `AccessToken` |
| Quick Connect (best for TV) | `POST /QuickConnect/Initiate`, poll `GET /QuickConnect/Connect?secret=`, then `POST /Users/AuthenticateWithQuickConnect` |
| Validate a token | `GET /Users/Me` |
| Library sync and hydration | `GET /Items` with `recursive`, `includeItemTypes`, `fields`, `startIndex`, `limit`, `ids`, `minDateLastSaved`, `userId`, `enableUserData`, plus native filters (`genres`, `years`, `isPlayed`, `isFavorite`, `person`, `sortBy`) |
| Home shelves | `GET /UserItems/Resume`, `GET /Shows/NextUp`, `GET /Items` sorted by date added, `GET /Library/VirtualFolders` for the list of libraries. Not `/UserViews` or `/Items/Latest`, which can write (section 3.2) |
| Favourites | Read: `GET /Items` with `isFavorite=true`, one library at a time. Save and remove: `POST` and `DELETE /UserFavoriteItems/{itemId}` |
| Collections and playlists | Exact requests for reading and changing them: section 3.4 |
| Playback negotiation | None needed for direct play: `GET /Items` with `MediaSources` has the codecs. `POST /Items/{itemId}/PlaybackInfo` only when `allowTranscode` is on (section 3.2) |
| Direct play | `GET /Videos/{itemId}/stream` with `static=true` and `mediaSourceId` |
| Transcoding | Use `TranscodingUrl` from the PlaybackInfo response |
| Progress reporting | `POST /Sessions/Playing`, `/Sessions/Playing/Progress`, `/Sessions/Playing/Stopped` |
| Subtitles | `/Videos/{itemId}/{mediaSourceId}/Subtitles/{index}/Stream.{format}` |
| Skip intro/credits | `GET /MediaSegments/{itemId}` (types Intro, Outro, Recap, Preview, Commercial) |
| Scrub thumbnails | `/Videos/{itemId}/Trickplay/{width}/tiles.m3u8` |
| Images | `/Items/{itemId}/Images/{imageType}` |
| Service identity for Core | API key from Dashboard (`/Auth/Keys`) |

Three things in the 12.x spec shape the design:

- The only auth scheme is the `Authorization` header. The legacy `X-Emby-Token` header and
  `api_key` query parameter do not appear. Always go through the SDK for auth.
- The HLS playlist routes (`master.m3u8`, `main.m3u8`) are not in the spec. Never build transcode
  URLs by hand; take `TranscodingUrl` from PlaybackInfo.
- `LibraryChangedMessage` carries `ItemsAdded`, `ItemsUpdated` and `ItemsRemoved`, which gives
  push-based incremental sync.

Confirmed in Phase 0 against the real server: the WebSocket is at `/socket?ApiKey=<token>` and
needs no start message for library changes. The header is `Authorization: MediaBrowser Client="..",
Device="..", DeviceId="..", Version="..", Token=".."`. Images load without a token.

### 3.1 Which server

JellyMind is built against two instances that are already running on the local network:

| Instance | Set by | Used for | Rule |
|---|---|---|---|
| The owner's Jellyfin server (12.4.0) | `JELLYMIND_JELLYFIN_URL` | Library, watch history, images, playback | Read only (section 3.2) |
| The owner's AI server, an OpenAI-compatible LiteLLM proxy | `JELLYMIND_AI_BASE_URL` | Embeddings, prompt understanding, speech-to-text | Inference routes only (section 4.8) |

Anything that would write to Jellyfin goes to a mock instead (section 3.3).

JellyMind works against an existing Jellyfin server with nothing installed on it. Development,
testing and everyday use all point at the server that is already running. Which server is
configuration, never code:

| Setting | Meaning |
|---|---|
| `jellyfin.url` | Server address |
| `jellyfin.apiKey` or `jellyfin.accessToken` | Credential, created by hand in the Jellyfin dashboard or taken from an existing session. JellyMind never creates keys itself |
| `jellyfin.username` or `jellyfin.userId` | Whose view to read when using an API key, which is not tied to a user. Given a username, the id is looked up with a read request |
| `jellyfin.allowSignIn` | Whether a password may be used to sign in. Off by default, because signing in creates a session on the server |
| `jellyfin.readOnly` | Read-only mode, see 3.2. On by default |
| `jellyfin.allowTranscode` | Whether read-only mode may ask the server to transcode. Off by default |

Order of precedence: environment variables (`JELLYMIND_JELLYFIN_URL` and so on), then a local
config file, then what was entered on the app's sign-in screen.

**Signing in from the app** takes a username and password, or Quick Connect. The options are "Remember
me" (on), "Read-only" (on) and an API key for listing playlists (optional). The password is sent to
the server once and never kept. With "Remember me" the access token and the API key are saved in a
file encrypted with a key from the operating system keychain; without it they last until the app
closes. An API key with no password still works in read-only mode, and then no session is created on
the server.

During development, settings and credentials are kept apart, and all of it is git-ignored:

| File | Holds |
|---|---|
| `.env.local` | Settings only: server addresses, the read-only switches, model names |
| `secrets/jellyfin.env` | Jellyfin username, user id, API key or token, and optionally a password |
| `secrets/ai-server.env` | The AI server's API key |

`scripts/secrets-init.sh` creates the two secrets files with blank values, and the owner fills
them in by hand. `scripts/with-env.sh <command>` loads all three into a command's environment;
`scripts/env-check.sh` reports which values are filled in without printing any. Credentials are
never committed, never written into docs or test fixtures, never pasted into chat, and never read
by the coding assistant: `.claude/settings.json` denies it access to `secrets/`, so it can only
use them through scripts that pass the values to a local process.

A password in `secrets/jellyfin.env` is used only when `JELLYMIND_JELLYFIN_ALLOW_SIGN_IN=true`,
because signing in creates a session and device record on the server (section 3.2). With the
flag off, the API key or token is used and the password is ignored.

### 3.2 Read-only mode

**Rule for building and testing: nothing on the live server changes.** JellyMind may read from it
and nothing else. In the owner's words:

- Do not change metadata on the Jellyfin server.
- Do not add, update or delete content on the Jellyfin server.
- Where a feature or a test needs to write, use a mock instead.

No route that alters metadata, content, user data or server state, and no route that makes the
server perform an operation, is called. This applies to the app, to Core, to tests, to scripts,
and to any manual request made while developing.

**Some of Jellyfin's GET routes write.** Reading the 12.4 server source turned up reads that
change the library as a side effect, so "GET only" is not enough by itself:

| Route | What it can do |
|---|---|
| `/Items/{itemId}/PlaybackInfo` (GET and POST), subtitle and attachment extraction | Full metadata refresh of an item that is a `.strm` link or has no known video stream. The server looks at the item's own first version, whichever version is named, so the rules ask that every version has been examined. The subtitle route also lets old query parameters (`itemId`, `mediaSourceId`, `index`, `format`) replace the ones in its path, so the rules pass only its four reviewed ones. Re-check both before reviewing a newer server version |
| `GET /Items/{itemId}` | Refreshes a person's metadata |
| `GET /Items/{itemId}/Images`, and an image that is still a remote link | Saves image changes to the item |
| `/UserViews`, and recursive queries with no parent | Creates or refreshes library view items |
| `/Items` asking for only collections or only playlists | The server drops the `parentId` and runs the unscoped query in the row above |
| `/Genres/{name}`, `/Studios/{name}`, `/Artists/{name}`, `/Years/{year}`, and `/Items` filtered by studio or artist name | Creates the item if it does not exist |
| Static stream of a disc image or folder | Starts ffmpeg |

| Kind of request | In read-only mode |
|---|---|
| `GET /Items` with `ids`, or with a `parentId` that an earlier answer showed to be a library, series, season or collection, `/UserItems/Resume`, `/Shows/NextUp`, `/Genres`, `/Users`, `/Library/VirtualFolders`, `/System/Info/Public` | Allowed, with reviewed parameters only |
| Collections, playlists and their titles | Allowed in the exact forms in section 3.4 |
| `searchTerm` on `/Items` | Blocked: it goes through search providers that have not been reviewed. Search runs on the device |
| Images | Allowed once item data shows the image is stored on the server |
| Direct play, `GET /Videos/{itemId}/stream` with `static=true` | Allowed once item data shows an ordinary local file with a known video stream |
| WebSocket: receive library changes, send keep-alives | Allowed |
| Every request that is not a GET | Blocked: playback reporting, played, favourite, rating, playlists and collections. The one exception is signing in, when the viewer does so in the app |
| Transcoding, remuxing and `PlaybackInfo` | Blocked unless `allowTranscode` is set. The desktop app leaves it off and converts on the viewer's own machine (section 5). A device that cannot convert, such as a Fire TV or a phone, sets it and asks Jellyfin (section 4.11, item 5). That adds two requests that are not GETs, in read-only mode too: the question how to play a file, and the request to stop converting. What Jellyfin then writes of its own is listed there |
| Metadata, library and admin routes | Blocked in every mode |
| Anything else | Blocked until someone reviews it |

How it is enforced, so it does not depend on anyone remembering:

1. **One guarded client.** Every Jellyfin request goes through `packages/jellyfin`. In read-only
   mode an interceptor passes only requests on an allowlist of method, path and parameters, and throws
   `ReadOnlyViolation` for anything else before it leaves the process. Default is deny, so a
   route nobody has reviewed is blocked.
2. **No side doors.** A lint rule forbids importing the Jellyfin SDK or calling the server's
   address anywhere outside that package. Media URLs for the player are built there too.
3. **Network-level block on desktop.** Electron's request filter applies the same allowlist to
   everything the window loads from the server's origin, which covers `<video>` and HLS requests
   that never pass through the interceptor.
4. **Checked against the spec.** A test walks every operation in the Jellyfin OpenAPI spec and
   fails if any non-GET operation outside the reviewed list would be let through.
5. **Pinned to the reviewed version.** The review covers Jellyfin 12.4. The client refuses to
   connect to any other minor version until its source has been checked for new side effects.
6. **Writes go to a mock, never to a Jellyfin server.** Tests and development work that must
   write (sign-in, progress reporting, mark watched) run only against the mock in section 3.3.
   The harness refuses to run them against any other address.

So that features which normally write can still be built and seen working, read-only mode keeps a
**local overlay**: marking watched, removing from Finish watching, favourites and playback
progress are recorded on the device and merged into what the UI shows, and are never sent. The
app shows a "Read-only" badge and the overlay can be cleared at any time.

**Clearing history** (asked for by the owner on 2026-12-27) uses the same route as "Mark as not watched", once for
each title, after the viewer has chosen the titles and confirmed. Jellyfin then drops the watched mark, the resume
position and the last-watched date, for a show with all its episodes. Favourites and lists stay. In read-only mode
it is recorded in the overlay only.

**Watch later** (asked for by the owner on 2026-12-27) is an ordered queue of movies, shows and episodes, kept on
this device in every mode. A show stands for its unwatched episodes, without specials. A title leaves once it is
watched, here or in another app; one that had been watched before it was added leaves once JellyMind sees it
finished again. It could become a playlist on the server later, so other devices share it.

Limits worth knowing:

- Jellyfin has no read-only API key. An API key has administrator rights and a user token can
  change that user's data, so the guarantee comes from JellyMind's guard, not from the server.
- Jellyfin does its own bookkeeping for authenticated requests (device last-seen, activity
  entries) and fills its own caches when asked for resized images or extracted subtitles. No
  client can avoid that. It does not touch the library, metadata or anyone's watch state.

An error that leaves the Jellyfin client is a `JellyfinError` with the status or the network reason and
nothing else. The error underneath holds the request, and so the viewer's token, the address and a
password being sent; it is dropped in one place, for the SDK's own requests too.

Read-only mode is lifted only by setting `jellyfin.readOnly: false` deliberately. In normal use
with it off, the only writes JellyMind makes are sign-in, playback reporting, the viewer's own
played, favourite and rating state, and changes to playlists and collections that the viewer
approved (section 3.4). It never edits metadata and never adds, updates or deletes media in any
mode: those routes are not on the allowlist with read-only on or off.

### 3.3 Mock Jellyfin for anything that writes

`packages/jellyfin-mock` is a small HTTP server that stands in for Jellyfin wherever JellyMind
would write. No real Jellyfin server, the owner's or a throwaway one, is written to.

- **What it implements.** The write routes JellyMind uses (sign-in, Quick Connect, playback
  start, progress and stop, played, favourite and rating, playlists and collections) and the reads needed to see their
  effect (resume list, next up, item user data), over an in-memory library.
- **Synthetic library.** A small set of invented movies and series with made-up titles. Nothing
  is copied from the owner's library into the repo.
- **Checked against the real API.** Every request the mock receives and every response it sends
  is validated against the Jellyfin OpenAPI spec pinned to the server's version, so a request
  the real server would reject fails in the mock too.
- **Records everything.** Tests assert on the exact requests sent: route, body and order.
- **Where it is used.** Unit and integration tests, CI (which cannot reach the local network),
  and a mock mode in the app for building the sign-in screens and the features that write.
- **Cannot be confused with a real server.** It listens on loopback only and identifies itself
  in `/System/Info/Public`. The write-test harness checks for that before sending anything.

What a mock cannot prove is that the real server behaves the way the spec says. Writes meet a
real Jellyfin server for the first time only when the owner turns read-only mode off.

The library has 18 movies, two series, two collections and two playlists, one of each named the way
SmartLists names its lists. It can serve a real media file for playback tests. The rating route is
not implemented yet, because nothing uses it.

### 3.4 Favourites, collections and playlists

**Favourites.** A viewer can save any movie, series or episode: a heart on every card and detail
page, and a My list screen.

- A saved title is Jellyfin's own favourite flag, not a JellyMind invention. Favourites made in
  other Jellyfin apps show up here, and the other way round.
- While read-only mode is on, saving is kept on this device only (the local overlay, section
  3.2). With it off, the favourite is sent to Jellyfin. It is the viewer's own user data, one of
  the three kinds of write this plan already allows, and it is built and tested against the mock.
- Favourites feed the home page (section 4.10).

**Collections and playlists: pick up what the server already has.** This is the preferred
route. JellyMind reads them and creates none.

| | On Jellyfin | Who sees it | What JellyMind does with it |
|---|---|---|---|
| Collection | A box set: a named group of titles, the same for everyone | Every user who may see its titles | A page per collection, a band on the Genres screen, home rows, "Part of" on detail pages, "next in this collection", a prompt filter |
| Playlist | An ordered list owned by one user, private, shared or public | Its owner and whoever it is shared with | A Playlists tab in My list, a page per playlist that plays in order or shuffled, a home row, prompts such as "play my Friday night playlist" |

**SmartLists.** The SmartLists plugin (jyourstone) builds playlists and collections from rules
and keeps them up to date. It needs Jellyfin 12, which matches this server.

- Everything it makes is an ordinary Jellyfin playlist or collection. Reading playlists and
  collections therefore picks up all of it, with no code specific to the plugin.
- That includes lists it fills from outside sources (Trakt, IMDb, TMDB, MDBList, Letterboxd) and
  its "TV channel" template, which interleaves shows like a channel. A channel is a playlist, so
  it needs only what playlists need: play in order and go on to the next item.
- Lists it manages carry a `[Smart]` suffix. JellyMind hides the suffix and shows a small "Smart"
  tag. Nothing depends on the suffix: if it changes, the list still shows as a normal list.
- Per-user playlists are separate Jellyfin playlists, one per user, so each viewer sees their own.
- The plugin has its own API (`/Plugins/SmartLists`), for administrators only, which can create,
  replace and delete lists. JellyMind never calls it. Rules are written in the plugin's own
  screen in the Jellyfin dashboard.
- Jellyfin's own Channels and Live TV features are something else and stay out of scope.
- Whether the plugin is installed has not been checked: the plugin list is an administrator
  route that is not on the allowlist. JellyMind does not need to know.

**Reading them without writing.** Each request was traced through the 12.4 source to the database
and then tried on the live server:

| Need | Request | Verdict |
|---|---|---|
| The viewer's libraries, without administrator rights | `GET /Items?userId=` with nothing else | Safe |
| List collections | `GET /Items` with `userId` and the collections library as `parentId`, no type filter | Safe |
| Titles in a collection | `GET /Items` with `userId` and the collection as `parentId` | Safe |
| Find the playlists folder | `GET /Library/MediaFolders` | Safe, administrators only |
| List playlists | `GET /Items` with the playlists folder as `parentId` and no `userId` | Safe, but only with an API key |
| The same with a `userId`, or any request for only collections or only playlists | | **Not safe**: the server drops the `parentId`. Blocked |
| Titles in a playlist, in order | `GET /Playlists/{playlistId}/Items` | Safe, and the server checks that the user may see it |

So collections work with any sign-in, and playlists need an API key. Someone who signs in with a
password can add one, on the sign-in screen or later in Settings. It is used for the two listing
requests above and nothing else: everything else, including the check of which playlists the viewer
may open, goes with their own sign-in. A user's token given in its place is refused. Without a key,
My list says how to add one.

**Making and changing lists.** The owner asked for this on 2026-12-26. It is done in the Console
(section 5.1), and only after the viewer approved the exact changes.

| | Read-only on | Read-only off |
|---|---|---|
| New playlist | Kept on this device | Private playlist on the server |
| New collection | Kept on this device | On the server, if it already has a collections library; else on this device |
| Lists on the server | Not changed. They can be copied to a list on this device | Playlists: add, take out, rename, reorder, delete. Collections: add and take out |
| Smart lists | Never changed: the plugin's rules would undo it | The same |

The write routes, reviewed in the 12.4 source, form a group of their own in the policy and are off in
read-only mode. What was found there decides what is offered:

- `DELETE /Items/{id}` deletes the item's folder from disk, whatever the item is. It is allowed only for an
  id that the server itself said is a playlist. **Collections on the server are never deleted**: on some
  set-ups their folder holds films.
- Making the first collection adds a library and starts a scan, so none is made where there is none.
- Renaming a collection means editing its metadata, so it is not offered.
- A playlist made here is never public or shared.
- A series put in a playlist becomes its episodes, so the viewer is shown the episodes before saving.
- Changing a collection needs that permission on the viewer's account. If it is missing, the console says so.

A sign-in without an API key still sees the playlists JellyMind made, because it remembers their ids.

## 4. JellyMind Core

### 4.1 Sync

1. **Full sync.** Page through `GET /Items` (recursive; Movie, Series, Episode first) with the
   fields needed for search: Overview, Genres, People, Tags, Studios, Taglines, OriginalTitle,
   ProviderIds, MediaStreams, DateCreated, DateLastSaved, Etag.
2. **Incremental.** `minDateLastSaved=<cursor>` on a timer, plus the `LibraryChanged` WebSocket
   message for near-immediate updates.
3. **Deletes.** `ItemsRemoved` from the socket, and a periodic id-only reconcile as the safety net.
4. **Embedding queue.** Each item becomes a search document (title, year, type, genres, tagline,
   overview, director, top cast, tags; episodes also carry series name and numbering). A content
   hash decides whether it needs re-embedding. Batched, rate limited, resumable. Each
   embedder in use (section 4.9) has its own queue and its own vectors, so a new model is indexed in
   the background while searches keep using the old one. A failing service delays its queue and
   nothing else.

   **As built.** The desktop app reads everything when it opens, then follows the server in three
   ways: the socket messages; a look every 5 minutes; and a new reading after the computer wakes or
   the socket reconnects, since what happened meanwhile was not told. A look asks for the id and
   `Etag` of every movie, series and episode, 1000 at a time, and hashes them. Only a different hash
   leads to a new reading, which finds additions, edits and deletions alike without trusting clocks.
   Lists and watch history are not in the hash, so about once an hour everything is read anyway.
   A failed reading keeps what was known and is tried again at the next look.
   `JELLYMIND_CHECK_SECONDS` changes the interval, for tests. The JellyMind server reads everything
   every 15 minutes and after socket messages.

5. **Collections.** Which titles belong to which collection is synced with the library and kept
   in the index. Playlists and favourites are not: they belong to one viewer and a playlist can be
   private, so Core reads them from Jellyfin for the calling viewer on demand and caches them for
   a few minutes, the same way as watch history.

In remote mode Core syncs with an admin API key and indexes everything. In embedded desktop mode
it can sync with the signed-in user's token and index only what that user can see.

### 4.2 Store

One logical schema, two implementations, one conformance test suite that both must pass.

| Table | Contents |
|---|---|
| `items` | One row per indexed item: ids, type, titles, series/season/episode fields, year, runtime, ratings, genres, tags, studios, people, overview, audio/subtitle languages, resolution, timestamps, content hash |
| `chunks` | Text units to embed. `meta` chunks now; `subtitle` chunks with start/end times later |
| `embeddings` | Chunk id, embedder fingerprint, vector. One set per embedder, because vectors from different models cannot be compared |
| `sync_state` | Cursor, last reconcile, embedding model fingerprint |
| `clusters`, `item_clusters` | Library themes found by clustering: label, description, centroid, members |
| `genre_aliases` | Maps inconsistent genre spellings onto one genre |
| `collections`, `collection_items` | Collections read from Jellyfin and their members. Read only; JellyMind does not edit them |
| `viewer_rows` | What belongs to a viewer, on a JellyMind server: media server, viewer, kind, id, value (section 4.11, item 2) |
| `channels` | Channels on a JellyMind server: media server, id, maker, whether it is for everyone, value (item 3) |
| `query_log` | Optional, local only, feeds the eval harness |

| Capability | DuckDB | Postgres |
|---|---|---|
| Lexical | `fts` extension, BM25 via `match_bm25` | weighted `tsvector` column + GIN. Each word is ranked by itself and weighted by how rare it is, since Postgres does not do that |
| Vector | One table per embedder with a `FLOAT[n]` column, exact `array_cosine_similarity` scan | One `pgvector` table for all embedders, exact scan |
| Fuzzy title | In Core, by shared letter groups over the titles in memory, so both stores behave the same | The same |
| Deployment | One file, one writer process | Any reachable Postgres with `vector` installed |

**Not using pgai.** It fills pgvector columns by calling an embeddings service. Its authors archived
it and stopped maintaining it in February 2026. It also needs a separate Python worker and works on
Postgres only. Core's embedding queue does that job for both stores.

DuckDB notes:

- The FTS index is not maintained on writes. Core rebuilds it after each sync batch.
- Start with exact vector scan. DuckDB's HNSW index (`vss`) is still labelled experimental, and
  persisting it needs an opt-in flag with a documented corruption risk on crash. Phase 2 has a
  benchmark gate that decides whether an index is needed at all at library scale.

### 4.3 Hybrid search

Run three retrievers in parallel under the same structured filter (type, genre, year range,
runtime, rating, people, language): lexical, vector, and fuzzy title. Merge with reciprocal rank
fusion (full text at a lower weight than meaning; the weight is set per embedder by the eval,
section 4.9), add small boosts (exact title, preferred type), over-fetch, then hydrate through Jellyfin.

### 4.4 Permissions and per-user state

The index is shared, but Jellyfin users can have different library access and parental limits.
Core answers with ids only, and only ids the caller may see. Before the first answer it lists what
that caller can see in Jellyfin, with the caller's own token, and keeps the list for five minutes.
Searches, similar titles, recommendations and themes are all limited to it, so a hidden title does
not take up a place in the results either. The app then reads the titles themselves from Jellyfin
with its own sign-in, so watched marks, playlists and artwork never pass through Core. What the
viewer has watched, saved or put in a list is sent with each question and not kept with the index.
A JellyMind server also keeps ratings, lists, marks and channels for each viewer, in tables of their
own (section 4.11, items 2 and 3).

Clients authenticate to Core with their Jellyfin access token. Core validates it with
`GET /Users/Me` and caches the result briefly. There is no separate account system. Embedded Core
listens on loopback only, with a per-launch secret.

### 4.5 Prompt handling

Typed and spoken prompts enter the same pipeline once speech is text.

1. **Fast path** (no model, a few milliseconds). A small grammar for commands: pause, resume, skip
   intro, next episode, subtitles on, "play <title>" when the fuzzy title match is confident.
2. **Planner** (optional LLM). Turns the prompt into a `QueryPlan`: intent (search, play, resume,
   continue series, similar to, refine, control, question), semantic query, lexical query,
   filters, sort, reference item, action. The model sees the library's real genre and tag names so
   filters map onto values that exist. Filters also cover "in my list" (favourites) and a named
   collection or playlist, and the model sees the viewer's list names for that. Follow-ups ("only the ones under two hours") refine the
   previous plan.
3. **No LLM configured.** Heuristics pull out years, known genres and words like "unwatched"; the
   rest goes to hybrid search. The app is fully usable with only an embeddings API.
4. **Execute.** Index search, Jellyfin-native queries, or a playback action.

Results render progressively: hybrid results for the raw text appear immediately, then update when
the plan arrives. The LLM never blocks the first paint.

**What to leave out** (built 2027-01-01). A plan has two fields for it, and both the rules and the
language model fill them.

- `filters.notGenres`: titles of these genres do not appear. "Comedies, no animation", "anything but
  musicals", "without westerns", "no horror, westerns or musicals". A title is of a genre exactly when a
  search for that genre finds it: the library's own genres, those named by tags, those matched with 7 of
  10 or more, and what the viewer set by hand over all of it. A title with only a touch of western stays.
  The chip reads "Not Animation".
- `avoid`: moods or themes to steer away from. "Not too dark", "nothing sad", "a heist, no clowns". Such
  titles rank lower and the plainest are gone. The chips read "Less dark" and "Less about clowns". This
  needs vectors; without a search model only the genres work, and no chip is shown for the rest.
- A few mood words also leave out a genre when they are said flatly: scary (and frightening, creepy,
  spooky, terrifying) is Horror, romantic (soppy, cheesy, sentimental) is Romance, funny is Comedy.
  "Nothing scary" gives both chips; "not too scary" only steers, so "horror but not too scary" works.
  So does "no westerns and not too scary", which keeps horror.
  Dark, sad and violent name no genre.
- "No shows" means movies and "not too long" means under two hours. A plot or a title is not a
  negation: "a man with no name", "a world without war". What the rules are unsure of goes to the model.
- Removing a chip brings the titles back. A follow-up narrows what is shown, and the later word wins:
  "horror", then "no horror", drops the wish.
- The Console's agents use the same plan ("a playlist of drama movies, no mysteries"), and mark picks
  made by mood as uncertain.
- *People* are left out by whole name: "thrillers, nothing with Mara Voss", "no Teo Lindqvist movies",
  chip "Not with Mara Voss" (`filters.notPeople`). Only full names the library knows, of two to four
  words; part of a name is not enough here, or somebody with a longer name would go too. The index holds
  up to 12 actors and 8 others for a title, so somebody further down the cast is not caught. A name the
  library does not know is treated as a theme. Episodes go with their show.
- *Channels* leave out genres for good (`notGenres` on the channel): "make a comedy channel, no
  animation" in the chat with or without a language model, or "Leave out" in the editor, for channels
  from rules and for those that fill themselves. It holds as the channel rotates and as titles are added;
  titles the channel starts from stay, since the viewer named them. The channel's page, its row in the
  guide and the chat's plan say "Not Animation". A mood is no lasting rule of a channel: one that names a
  genre becomes that genre ("scary" is Horror, and the chat says so), another counts only when the first
  titles are chosen, and the chat says that later joiners are not checked. Not built: lasting moods for a
  channel (a new question to the index, and an answer for when the index is away), people left out of a
  channel, and changing what an existing channel leaves out from the chat. The television says and
  edits what a channel leaves out since 2027-01-02 (section "Fire TV: the second batch").
- *Channels and versions that do not match.* New app and new server: works on every device. Old app, new
  server: the channel shows with nothing left out, and the server keeps the setting when the old app
  renames or edits it. New app, old server: saving such a channel is refused ("older version. Update it
  first"), because it goes to a route the old server lacks, so no half channel is kept. A new app that
  connects its own channels to an old server for the first time: the server drops the setting, this
  device still applies it from its own file, other devices do not.
- *How steering works.* A mood is looked for with a fuller phrase, since one word finds other things
  ("dark" also finds night scenes): "a dark, bleak and grim story" told dark titles apart far better. A
  title is dropped when it is close to what is avoided (one standard deviation above the library's
  average) and closer to that than to what was asked for; the rest are ordered by wanted minus avoided.
  Tried with the built-in model on 52 invented titles, 12 descriptions against 4 moods:

  | Rule | Unwanted titles in the first 8 | Good titles pushed out of the first 8 |
  |---|---|---|
  | Nothing | 15% | 3% |
  | Drop what is closer to the avoided than the wanted | 8% | 2% |
  | The same, and rank by wanted minus avoided (built) | 5% | 7% |
  | Drop everything fairly close to the avoided | 3% | 9% |

  With nothing to compare with ("dramas, nothing sad", or "like X but not too dark") titles plainly of
  that mood are dropped and the order stays; if that would drop more than half, only the extremes go and
  the mildest come first.
- *Limits.* Closeness is measured against the library's average, so a library with nothing dark still
  loses a few of its darkest titles. At most five things to avoid count in one search. Not tried on a
  real library.
- *Versions that do not match.* A search answers with what was really left out, and the app shows chips
  only for that. An older server drops the new fields silently, so the titles stay and no chip claims
  otherwise. An older app with a newer server gets the titles left out without a chip.

Planner implementation: the planner sits behind an interface with two providers.

- **Default: the owner's AI server.** OpenAI-compatible chat completions with a JSON-schema
  response format for the `QueryPlan`, validated with zod. In the Phase 0 spike `fast` gave a valid
  plan 8 times out of 8, and the right one 8 out of 8 once the prompt defined each intent. It
  takes about 4 seconds (slowest 7), so showing text results first matters. An invalid plan is retried once and
  then dropped in favour of the heuristics in step 3. The model is named in config. Prompts stay
  on the local network. 
- **Optional: Claude through the Anthropic API.** Anthropic TypeScript SDK with structured
  outputs, prompt caching on the stable instructions and vocabulary, and handling for refusal
  and schema-failure stop reasons. Model `claude-opus-5-6` at low effort (it requires 30-day
  data retention on the Anthropic account), or `claude-haiku-5-5` when latency matters more than
  nuance. Off unless the owner turns it on, since it sends prompts off the network.

### 4.6 Speech

Speech is read by a small model built in to JellyMind: Moonshine base (MIT, about 67 MB, English only). It
runs on the CPU, and the sound never leaves the machine. With `JELLYMIND_STT_MODEL` set, the owner's AI server
is asked first through `/v1/audio/transcriptions`, and the built-in model takes over when that fails. Mobile
can use the platform's on-device recogniser instead.

- The microphone is open only while listening. A tap on the button or V listens until the speaker stops;
  holding V listens until it is let go; Escape cancels. A film is muted meanwhile.
- Titles and names are where speech recognition fails. What was heard is compared by sound with the
  titles and people in the library, after words such as "play", "something like" and "movies with".
  Anything that reads as a description is left alone.
- On a shared server, only titles the caller may see are used to correct what was heard.

### 4.7 Core API

| Route | Purpose |
|---|---|
| `GET /health` | Whether it is running. Needs no sign-in |
| `GET /v1/jellyfin` | The address, id and name of the Jellyfin server it belongs to. Needs no sign-in |
| `GET /v1/status` | How much is indexed, which embedders are in use, whether there is a language model, the queue at each model, and the memory, processor time and disk the server uses |
| `POST /v1/read` | A prompt read by the rules, at once |
| `POST /v1/hear` | Speech to text: 16-bit samples at 16 kHz, up to 4 MB |
| `POST /v1/plan` | A prompt read by the language model, in seconds |
| `POST /v1/find` | Carries out a plan |
| `GET /v1/similar?id=` | Similar titles |
| `POST /v1/home` | Picks, "because" rows and themes for the taste sent with it |
| `GET /v1/mine?known=` | All that is kept for the viewer, with the channels they see. Nothing when `known` is still its version |
| `POST /v1/mine/put` | Writes rows |
| `POST /v1/mine/remove` | Deletes rows of a kind, by id or all of them |
| `POST /v1/mine/add` | Takes over what a device kept by itself, where the server never had it |
| `POST /v1/channels/save` | Makes or changes a channel |
| `POST /v1/channels/save-leaving-out` | The same, for a channel that leaves genres out. An older server has no such route, and so never keeps half of one |
| `POST /v1/channels/remove` | Deletes a channel |

Every answer is `{ "ok": ... }` or `{ "problem": "..." }`. Send `Authorization: Bearer <Jellyfin token>`.
An API key belongs to no user, so it also needs `X-JellyMind-User: <user id>`; with a user's own token
that header is ignored.


The server speaks plain HTTP. Outside the home network, put it behind a proxy with TLS, because the
token is sent with every request.

### 4.8 Configuration

```yaml
jellyfin:   { url: http://jellyfin:8096, apiKey: ..., username: ..., readOnly: true, allowTranscode: false, allowSignIn: false }
store:      { kind: duckdb, path: ./jellymind.duckdb }
# store:    { kind: postgres, url: postgres://user:pass@host/db }
ai:         { baseUrl: http://ai-host:4000/v1, apiKey: ..., maxParallel: ... }   # one OpenAI-compatible server
embeddings: { source: auto, model: ..., dimensions: 1024 }     # auto | built-in | server
llm:        { provider: openai-compatible, model: ... }        # optional
# llm:      { provider: anthropic, model: claude-opus-5-6 }    # optional alternative
stt:        { model: ... }                                     # optional
```

`embeddings`, `llm` and `stt` use the `ai` server unless one of them sets its own `baseUrl` and
`apiKey`. During development these values come from `.env.local` and the files in `secrets/`
(section 3.1).

**The AI server.** One OpenAI-compatible endpoint serves all three AI jobs: the owner's LiteLLM
proxy on the local network. JellyMind uses it like this:

| Job | Route | Model setting |
|---|---|---|
| List what is available | `GET /v1/models` | — |
| Embeddings, when offloaded (section 4.9) | `POST /v1/embeddings` | `JELLYMIND_EMBEDDINGS_SOURCE`, `JELLYMIND_EMBEDDINGS_MODEL`, `JELLYMIND_EMBEDDINGS_DIMENSIONS` |
| Prompt understanding | `POST /v1/chat/completions` | `JELLYMIND_LLM_MODEL` |
| Speech-to-text | `POST /v1/audio/transcriptions` | `JELLYMIND_STT_MODEL` |

- `JELLYMIND_AI_MAX_PARALLEL` is how many requests each of its models gets at once. Leave it empty and JellyMind
  finds out (section 4.11).
- Only these inference routes are called. The proxy's administration routes (keys, models,
  configuration) are never used, so JellyMind changes nothing on the AI server either.
- Library text sent for embedding, prompts and audio go to this server and nowhere else, unless
  the owner turns on a provider outside the network.
- As of 2026-12-26 the server offers three model names (`coder`, `critic`, `fast`) that all
  point at one chat model. It has no embeddings model and no speech-to-text model. Both
  are optional there, since JellyMind has its own.
- `GET /v1/capabilities` reports which of the three jobs has a model configured, and the app
  hides what is missing: if no embedder is available at all, search falls back to full text only.
- Tests and CI use a fake AI provider with deterministic embeddings and canned plans, since CI
  cannot reach the local network. Evals run against the real AI server.

### 4.9 Embeddings: built in, with offloading

JellyMind carries a small embeddings model, so search by meaning works with no AI server. The work
can be offloaded to one. DuckDB and Postgres store and search vectors; neither makes them.

| `JELLYMIND_EMBEDDINGS_SOURCE` | Vectors are made |
|---|---|
| `auto` (default) | On the AI server when an embeddings model is named, with the built-in model indexed too, as the backup |
| `built-in` | On this machine only |
| `server` | On the AI server only |

- **Falling back is immediate.** Both indexes are kept, so when the server fails a search moves to
  the built-in index. A search gives the server 3 seconds, then skips it for a minute.
- **Last resort, no model.** "More like this" from genres, people, decade and distinctive plot
  words, and full text for prompts.
- **It ships with the app.** `pnpm model` fetches the files at build time, pinned to a revision and
  checked against checksums. The app never downloads a model. It runs on the CPU in the Core process.
- Some server models expect a prefix on queries and documents. The server route has no setting for
  that yet; add one when such a model is chosen.

**Trial, 2026-12-26** (`spikes/embeddings.ts`). 382 real titles. For 53 of them, the owner's chat model
described the title from memory without naming it, and each method had to find it. Exact scan.

| Method | Right title first | In top 5 | In top 10 | Size | Per title | Licence |
|---|---|---|---|---|---|---|
| Full text only | 40% | 62% | 70% | none | | |
| bge-small-en-v1.5 | 51% | 79% | 91% | 33 MB | 6 ms | MIT |
| bge-small with full text at half weight | 62% | 79% | 91% | | | |
| snowflake-arctic-embed-s | 42% | 70% | 83% | 33 MB | 6 ms | Apache 2.0 |
| granite-embedding-small-r2 | 42% | 74% | 79% | 53 MB | 8 ms | Apache 2.0 |
| multilingual-e5-small | 32% | 62% | 72% | 145 MB | 7 ms | MIT |
| bge-base-en-v1.5 | 58% | 85% | 91% | 114 MB | 19 ms | MIT |
| gte-base-en-v1.5 | 53% | 79% | 87% | 145 MB | 23 ms | Apache 2.0 |
| nomic-embed-text-v1.5 | 51% | 77% | 87% | 146 MB | 26 ms | Apache 2.0 |
| granite-embedding-r2 | 45% | 77% | 87% | 163 MB | 33 ms | not stated |
| embeddinggemma-300m | 79% | 94% | 96% | 213 MB | 40 ms | Gemma Terms of Use |

- With 53 queries, gaps of a few points mean nothing. Gemma's lead and full text's gap are larger
  than that. The weights were compared on the same queries, so they are a starting point only. The
  descriptions came from one chat model; the Phase 2 eval set needs prompts people really type.
- Equal weight for full text helps the small models and hurts Gemma.
- For similar titles, every model put titles from the same collection close together (90 to 96%).
  The no-model method reached 66%.
- **Built in: EmbeddingGemma** (decision 16). bge-small stays in the same table
  (`packages/ai/src/models.ts`) and is one line to switch to. At 40 ms each, the whole library of about
  2,800 movies, shows and episodes takes around two minutes to index, once.
- Full text must not outvote it: every weight tried lowered its score on descriptions. It is still
  needed for names and exact titles, which this trial did not test. The Phase 2 eval sets the weight.
- **Licence.** The Gemma terms allow shipping it. Every release must carry the `Notice.txt` that
  `pnpm model` writes, a copy of the terms, and the terms' use restrictions in JellyMind's own licence
  or terms of use. The model files are not in git.
- Works in a packaged macOS app, in a utility process (`pnpm spike:model`). The runtime adds about
  45 MB. The version in use has no files for Intel Macs; their package carries the last one that has
  (1.23.2, pinned by checksum, section 6.8). Windows and Linux run it in the packaged app on GitHub's
  machines.
- The trial was in English only. A library in other languages needs its own.

### 4.10 Recommendations

Built on the same embeddings as search. Full design in
[design/design-plan.md](design/design-plan.md) section 5.

- **Similar titles.** Nearest neighbours, re-ranked by shared people and genres, diversified.
- **Taste profile.** A few interest points per user, computed from watch history, favourites,
  ratings and "Not interested" marks.
- **Ratings.** 1 to 5 stars, on the page of a title. Five count like a favourite and four half as
  much. Three say no more than watching it did. One and two count against titles like it, whatever
  else is known of the title. A rated title is not recommended again.
- **Library themes.** Spherical k-means over movie and series embeddings at two levels, named by
  the LLM when one is configured and by distinctive genres and decade when not. Re-run weekly or
  after a 5% library change, with clusters matched to the previous run so names stay stable.
- **Favourites.** Used three ways. As taste: a favourite is the strongest positive signal and
  does not fade. As intent: a title saved but not yet watched is something the viewer means to
  watch, so it can be the hero and sits in a "From your list" row. As seeds: "Because you saved
  *X*" rows, which give a new viewer a personal home page before there is any watch history.
  Favourites kept on the device in read-only mode count too.
- **Collections and playlists.** Rows for the viewer's playlists and for collections, and "Next
  in *collection*" after finishing one of its titles. A title the viewer put in a playlist
  themselves is a mild positive signal. Lists made by rules (SmartLists) are shown but not read
  as taste, because the viewer did not pick their contents.
- **Home composer.** Assembles and orders rows per user, attaches a reason to each, and enforces
  limits on repeats across rows.

### 4.11 Many viewers: the server at scale

All seven items are built, the fourth not yet tried on the owner's PC. They are in the order they were built: what a small home
server needs first, more than one process last. The owner settled the open questions on 2026-12-29
(section 8, decisions 17 to 22).

**Where it stands.** One process is load-tested (item 6). The rest is read from the code.

| Area | Today | With many viewers |
|---|---|---|
| Sign-in | Every request carries the viewer's Jellyfin token. Nothing is tied to one process | Ready for a load balancer as it is |
| Search and recommendations | Per viewer, and only what that viewer may see | Fine on one process on a fast machine: 50 viewers with 2,000 titles, about 20 with 20,000 (item 6) |
| Background work | The process that answers requests also reads the library, makes embeddings and sorts genres | Two processes would each do that work again, and each would hold its own copy of the library |
| Database | A DuckDB file unless a Postgres address is set | DuckDB is for one process. More than one needs Postgres |
| Ratings, playlists, channels | Kept by the server for each viewer (items 2 and 3). Files on the desktop without one | The same on all of a viewer's devices. Channels can be for everyone |
| Streaming | Video goes from Jellyfin straight to the app, which converts it on the device when it must | The load is Jellyfin's. A Fire TV or phone cannot convert, so it asks Jellyfin to (item 5) |
| Slow requests | Every request to a model waits its turn, and viewers take turns (item 1) | A full language model does not hold up plain searches |

**1. A queue in front of the AI server.** Measured on the owner's AI server on 2026-12-29 (a LiteLLM
proxy on the home network, model `fast`, short requests; the other models were not measured):

| At once | Tokens a second, each | Tokens a second, together | All done after |
|---|---|---|---|
| 1 | 87 | 84 | 1.1 s |
| 2 | 59 | 112 | 1.7 s |
| 4 | 42 | 160 | 2.4 s |
| 8 | 43 | 163 | 4.7 s |

It works on four at a time and lines the rest up itself. It refuses nothing and names no limit: no
"busy" answer, no "retry after", no limits in its model list. So being full shows only as waiting,
and what it can take has to be measured.

Built, in `packages/ai` (`gate.ts`, `measure.ts`, `pace.ts`, `resource.ts`). Every request Core sends to a
model waits at one gate: questions, speech, and vectors for searches and for the library.

- *Whose turn it is.* Each model on the AI server has its own limit. A viewer's request goes before background
  work (sorting genres, naming themes, vectors for the library), and viewers take turns, so one busy
  viewer cannot starve the others. Background work never takes the last free place when there is more
  than one. A question still cuts off genre sorting and keeps it quiet for a minute, as before.
- *Waiting has an end.* A question waits 8 seconds for its turn and is then answered without the
  language model, as when there is none. The vector for a search waits 2 seconds, and then the search goes by words.
  Speech waits 5 seconds, tries the built-in model, and then says to try again. Background work waits
  10 minutes and tries later. A request that is called off leaves at once.
- *What it can take.* `JELLYMIND_AI_MAX_PARALLEL` wins, for every model on the AI server. Otherwise a server at a private
  address is measured once: "Count from 1 to 10", at most 16 tokens, asked once to load the model and
  then 1, 2, 4 and 8 times at once. The limit is the last step that gave at least 15% more tokens a second
  together than the one before, or answers a second when tokens are not counted. A step up to 4 that did
  not is tried once more. That is 20 requests at most, for the models in use only. It never asks for more than 8
  at once, and a refusal ends it. Until then the limit is 2.
- *When it measures.* After the start, when nothing else is running. A viewer's request ends the
  measurement, which is tried again later. The result is kept with the index for 7 days, or until the
  server's list of models changes; both are looked at when JellyMind starts and once a day.
- *Following the answers.* Only answers to the same kind of question, given while every place was
  taken, are compared, 12 at a time. More than twice the usual time takes one place away. So does a refusal or
  a timeout, once in 10 seconds. When there is a queue and the pace is usual, one place is added, and
  taken back unless it gives half of what it could. The next try comes after 5 minutes, and after twice as long each time
  it fails, up to an hour. The limit stays between 1 and 16.
- *Local or hosted.* Private means loopback, the private IPv4 and IPv6 ranges, link-local, `.local`, and names
  without a dot. Anything else is taken as a service: it is not measured, and starts at 4. From any server,
  `429` and `503` stop the queue until `retry-after` or `x-ratelimit-reset-*` says (at most an hour), or
  for 1 second, doubling to a minute, when they say nothing.
- *Models on the JellyMind machine.* Embeddings and speech share one queue, since they use the same
  processor. One runs at a time for every four processors after leaving one free, so one at a time
  up to eight processors, and never more than four. Each after the first also needs a free GiB of memory. The library is learned
  one text at a time, and only while no viewer needs these models. A model uses four
  threads, or one fewer than the processors on a machine with four or fewer.
- *One process or several.* With a DuckDB file the places are counted in memory. With Postgres they are
  rows that run out after 30 seconds and are renewed every 10, so a process that dies gives them back,
  and processes take turns too. Each process follows the answers it gets by itself, and a pause is known only to the process that was
  told. The built-in models are never shared.
- *Seeing it.* `/v1/status` has a `queues` list: the limit, whether it was set, measured, assumed or worked
  out from the machine, and how many are running and waiting in that process. Settings shows one line of it.
  `node scripts/ai-capacity.ts` measures the server by hand.

Not behind the gate: the Console's own questions in the desktop app, which come one at a time from another process.

**What is assumed.** One small machine that is busy with other things: the owner's is a Windows 11
PC with 16 GB and an old four-core processor, which also runs Jellyfin (section 8, decisions 20 to
22). So the default is one process, a DuckDB file, and the built-in models taking turns. Nothing
below asks for Docker, Postgres or a second machine. Larger setups add those; they are not needed
to start.

**2. What belongs to a viewer, kept by the server.** Built. It is in JellyMind's own database, by
media server and viewer, so it follows the viewer to every device and works while Jellyfin is
read-only: ratings (1 to 5 stars, counted in recommendations), playlists made in JellyMind, the Watch
later queue, Not interested, and how far each channel has been watched. In read-only mode also the
watched marks, places and saved titles. Nothing here is written to Jellyfin. An app without a
JellyMind server keeps its files as before.

- *Who is asking* comes from the token as Jellyfin confirms it. No route takes a viewer. An API key
  belongs to nobody and can already read everything on Jellyfin, so it still names its user in a header (section 4.7).
- *Rows.* One table for all of it, a row for each title, list or channel. The ids of the media server
  and the viewer are only compared, so another kind of media server needs no other table. Tables are
  added to an existing database when it is opened.
- *Two devices.* The last write of a row wins, in the order the server gets them. Watching and saving
  a title are two rows, so neither undoes the other. The queue has a rank for each title, and moving
  one writes only that one. A deleted row stays as a mark without a value.
- *Waiting.* One viewer's write does not wait for another's or for the library being read. On DuckDB
  each has a connection of its own, and only writes of the same viewer line up. On Postgres each is one
  statement that locks only its own rows.
- *A device with files of its own.* The first time it reaches a server, its files are added where the
  server never had such a row, deleted ones included. The files stay as they are and show again after
  going back to "this computer". What is changed in them after that is not sent.
- *Keeping up.* The app looks once a minute, and when its window comes to the front. When the server
  is away, the copy fetched last shows, also after a restart. A change then fails and says so; it is not
  kept for later.
- *Limits.* 10,000 titles in a list, 500 lists, 2,000 titles in the queue, 200 channels a viewer.

These rows cannot be made again from Jellyfin, unlike the index beside them. So the server's
database file is now something to back up, and not to delete.

**3. Channels of the server.** Built. "For everyone" in the channel editor, shown only with a
JellyMind server, makes a channel that is kept once and that every viewer sees, each with only the
titles they may see. One that starts only from titles a viewer may not see is not shown to them. Its
name is shown as it was typed. Any signed-in viewer may make one; only its maker or a Jellyfin
administrator may change or delete it, and the server checks that. Whoever changes a channel without
seeing all of its titles does not take the others off. Others see "Shared", and not who made it. A
viewer's own channels are kept the same way and stay private, also from administrators, and those
made from the Console are private too. Every viewer has their own place on a channel, so one person
watching does not move it for the others. The server keeps what a channel is and where each viewer
is; the app works out the lineup, from the same code as on the desktop, with what it reads from
Jellyfin.

**4. The server on Windows, and looking after its database.** Built, and tested on a Mac against the mock.
CI has a Windows job for it, which first ran on 2026-12-30: on GitHub's Windows machine the unit tests pass,
and the server starts, copies its database, stops, survives being cut off, goes back to a copy, and is
installed as a startup task and removed again. That run found that stopping failed when no task was
installed (PowerShell's exit code, now fixed) and that tests which write to disk many times need several
times as long there. Not tried: the owner's own PC, with its settings, firewall and Jellyfin. The README
says how to run it.

- *Starting.* `node apps/server/src/main.ts` reads `settings.env`, and `secrets.env` beside it, from the user's own
  `JellyMindServer` folder, or from where `--settings` says. The environment wins over the files, and when it names a
  Jellyfin server the files are not looked at, so development is as before. Each setting that is missing or wrong gets
  a line of its own. The database, the log and the copies are in the same folder.
- *Starting with the machine.* `manage.ts install` makes a scheduled task. A Windows service has to answer the service manager, which
  node cannot do without a program in between. The task starts with Windows and is looked at every minute, which starts
  it again when it died. It runs as the owner, signed in or not, without a password kept and without
  administrator rights. Installing also lets the home network through Windows' firewall. The log starts a new file at 2 MB and keeps three older ones.
- *Stopping.* Windows has no signal for it, so `manage.ts stop` leaves a file in the settings folder that the server looks for
  every second. It first keeps the task from starting the server again. Ctrl+C, Ctrl+Break and closing the window work too. Requests get 8
  seconds to finish, or 2 when the window is closed. A second request ends it at once. Windows does not tell node when the machine shuts down, so then the server is cut off.
  Nothing that was saved is lost: the database puts itself right when it is opened next, which the tests do.
- *One address.* `GET /v1/jellyfin` tells anyone which Jellyfin server it is, and nothing that Jellyfin does not tell. The address is
  `JELLYMIND_JELLYFIN_PUBLIC_URL`, or else the one the server uses. When that one only works on the
  machine itself, the server says so in its log and gives an app the address it reached JellyMind at, with
  Jellyfin's port. The app shows the server's name and address, checks its id, and signs in there.
- *Copies.* Once a day, the last 7 kept, made while the server runs. On a Mac, with 27,500 titles and their
  vectors (145 MB), a copy took 1 second, and searches meanwhile at most 33 ms instead of 18. With Postgres
  it is the administrator's work, and the log says so. `manage.ts restore` goes back to a copy and
  keeps the database that was there under another name.
- *Never replaced.* A database that does not open, or that is gone while there are copies of it, stops the start with a sentence
  about restoring. An index that does not fit this version is dropped inside the file and read again. The
  viewers' tables are never touched.
- *What it costs.* `/v1/status` has a `usage` part. Idle on a Mac with the 26 titles of the mock: 301 MB with the built-in search model
  loaded, 88 MB without it, and no processor time worth naming.

Still to check, by CI after a push: the DuckDB full-text extension and the built-in models on Windows, the task itself, and
the stop. Only on the owner's PC: starting after a restart with nobody signed in, Ctrl+C in a console,
the firewall rule from another device, and memory and processor beside Jellyfin with the real library.

**5. Converting video for the Fire TV: Jellyfin does it.** Settled by the owner on 2026-12-29
(decision 24). Playing a file as it is stays between the app and Jellyfin, so any number of viewers
on the same title or different ones is Jellyfin's work, and JellyMind is not in the way. A Fire TV
or phone cannot convert what it cannot play, so it asks Jellyfin: the app says what the device can
play, and Jellyfin answers with the file as it is, the same picture and sound repackaged, the sound
alone converted, or a full conversion, sent as an HLS stream. JellyMind's server is not in the
stream and runs no ffmpeg, so the converter of its own that stood here is dropped.

- *The address is Jellyfin's.* A converted stream is always played from the address Jellyfin gives,
  never one the app puts together (section 3).
- *What may be asked.* Only with `allowTranscode` set, only for a file the server has already
  examined, so that asking cannot set off a metadata refresh, and never for a live stream. A Fire TV
  or phone sets it. The desktop app leaves it off and converts locally as before.
- *Stopping.* When the viewer stops, the app tells Jellyfin to stop converting, so nothing keeps
  running on a small machine.
- *Limits are Jellyfin's.* How many conversions run at once, the hardware encoder, and who may
  convert are set in Jellyfin's dashboard and in each user's permissions. JellyMind adds no limit of
  its own, so there is no "all converters are busy" from JellyMind. A viewer whose Jellyfin account
  may not convert is told so in plain words.
- *What it costs the owner's PC.* Counted on the owner's library on 2026-12-29 with reads only
  (`apps/desktop/test/survey.ts`, an estimate from each file's formats; Jellyfin was not asked):

  | | Files | Play as they are | Repackaged | Sound converted | Fully converted |
  |---|---|---|---|---|---|
  | Movies | 410 | 0 | 0 | 18 | 392 |
  | Episodes | 2,665 | 424 | 33 | 174 | 2,034 |

  So four files in five need a full conversion on a Fire TV, nearly all of them MPEG-2 from DVDs.
  How many of those the PC can convert at once has not been measured.

Built, against the mock only. `packages/jellyfin` has the description of what a Fire TV plays
(`device.ts`), the question to Jellyfin and its answer as a plan for the player (`playback()`), the
stop (`stopConversion()`), and a change of sound track, subtitle or place as one call. The rules
allow the question, the two playlists, the pieces and the stop, each with reviewed parameters only.
Nothing uses it yet: the Fire TV app will, and the desktop and server keep `allowTranscode` off.

What the Jellyfin 12.4 source says these requests write, read on 2026-12-29:

| Request | What Jellyfin writes |
|---|---|
| The question how to play a file | Nothing, for a file it has examined. For a `.strm` link, or a title whose first version has no known video stream, it would refresh the metadata, so the rules refuse those, and a title with any unexamined version |
| The first playlist | Nothing |
| The list of pieces | When an MKV file's picture is only repackaged, it works out where the key frames are and keeps that in its database. Nothing a viewer sees changes |
| A piece | Starts ffmpeg, which writes pieces to the transcode folder and a log to the log folder. With a subtitle drawn in, it first takes subtitles and fonts out of the file into its own data folder, and keeps them |
| The stop | Ends ffmpeg and deletes the pieces |

No media file and no metadata a viewer sees is written. The key frame positions and the extracted
subtitles and fonts stay on the server afterwards, which is more than temporary files.

What the player has to know:

- Stop the player before stopping the conversion: a piece asked for afterwards starts it again.
- The stream covers the whole title from its beginning, so the player jumps to the place itself.
- Without playback reports, Jellyfin ends a conversion about a minute after the last piece was
  asked for, and the next piece starts it again.
- An account that may not convert gets no error from Jellyfin: it sends the picture or sound
  unconverted, which on a Fire TV never starts and gives no error. So the app reads the account's
  permissions itself and says so in plain words.
- The stream's address carries the viewer's token. It is never logged, shown or stored. The TV
  signs in as the viewer, never with the administrator's API key.
- Without a bitrate limit Jellyfin assumes 8 Mbit/s and would convert larger files for that alone, so
  the app names a limit far above any file. Without "no subtitle" it may pick one from the
  viewer's settings and convert the whole picture to draw it in, so the app always says which.

Assumed on the safe side, because the test app did not show otherwise; each costs the server work
if wrong, and is to be tried on a real stick: no HEVC inside HLS, stereo at most, 8-bit picture
only (so no HDR), no interlaced H.264 or HEVC, HEVC in MP4 labelled `hvc1` only, and only a file's
first sound track without repackaging. A chosen subtitle is drawn into the picture.

Checked once against the owner's Jellyfin, with the owner's agreement, on 2026-12-30:
`apps/desktop/test/convert-check.ts` asks a server to convert the beginning of one title and stops
it again; it refuses to run without `--may-start-a-conversion`, and `--episode` picks among episodes
only. For one DVD episode Jellyfin answered in 48 ms with a full conversion (container, picture and
sound not supported), gave both playlists in 44 ms and the first piece of video, 213 KB, in under
a second, and accepted the stop. So the question, the playlists, the pieces and the stop work on
the real server as on the mock. One run says nothing about a whole episode, a film, a jump, two
viewers at once, or how busy the PC gets.

Not checked: anything on a real stick. The app's player is described under "Fire TV: the player".

**6. A load test.** Built, for one process. `pnpm load` starts the mock Jellyfin with an invented library,
a stand-in AI server that takes four at a time and lines the rest up, and the real server in a process of
its own. Each viewer is signed in as somebody else, sees a different part of the library, and searches, asks, opens Home and
channels, rates and saves, with pauses of a few seconds. The same seed gives the same viewers. It takes no
address and refuses any that is not this machine. CI runs a short form that fails on an error or a slow
search. The README says how to run it.

Measured on 2026-12-29 on the development Mac (Apple M5, 10 processors, 32 GB), which is far faster than the
owner's PC. Times in ms: the middle one, and what 95 of 100 stayed within. "First" is the first request after signing in,
when Jellyfin is asked what the viewer may see. "Held back" is the same Mac on its slow cores with slowed disk access,
and the server told that it has four processors.

| Titles | Viewers | Requests a second | Plain search | Home | First | Rating | Memory at most | Processors busy |
|---|---|---|---|---|---|---|---|---|
| 2,000 | 1 | 0.4 | 9 / 66 | 24 / 24 | 46 / 46 | none | 750 MB | 0.02 |
| 2,000 | 5 | 2.0 | 47 / 64 | 33 / 45 | 39 / 43 | 9 / 10 | 664 MB | 0.07 |
| 2,000 | 20 | 7.7 | 41 / 63 | 27 / 53 | 22 / 39 | 9 / 10 | 748 MB | 0.27 |
| 2,000 | 50 | 18.8 | 36 / 65 | 25 / 47 | 20 / 76 | 5 / 13 | 758 MB | 0.56 |
| 20,000 | 1 | 0.4 | 80 / 86 | 115 / 115 | 249 / 249 | none | 1,169 MB | 0.03 |
| 20,000 | 5 | 1.9 | 54 / 81 | 75 / 173 | 167 / 232 | 3 / 3 | 1,036 MB | 0.08 |
| 20,000 | 20 | 7.6 | 52 / 160 | 108 / 168 | 618 / 1,053 | 3 / 8 | 1,231 MB | 0.32 |
| 20,000 | 50 | 18.0 | 56 / 1,923 | 146 / 564 | 2,756 / 5,256 | 3 / 89 | 1,535 MB | 0.72 |
| 2,000, held back | 5 | 2.0 | 121 / 190 | 105 / 189 | 29 / 46 | 11 / 11 | 622 MB | 0.17 |
| 2,000, held back | 20 | 7.7 | 120 / 405 | 122 / 174 | 173 / 282 | 12 / 122 | 723 MB | 0.68 |
| 2,000, held back | 50 | 17.9 | 128 / 3,213 | 158 / 564 | 934 / 1,680 | 11 / 157 | 789 MB | 1.55 |

- *How many viewers.* The limits are 300 ms for 95 of 100 plain searches and 1 second for everything else but the language
  model. With 2,000 titles the server kept to them with 50 viewers, held back with 5. With 20,000 titles it did
  with 5, and missed with 20 by 53 ms on the first request.
- *What is slow is everybody arriving at once.* All viewers of a step open the app within 5 seconds. From 10
  seconds on, 95 of 100 searches with 50 viewers were within 62, 131 and 302 ms (2,000 titles, 20,000, held back).
- *While the language model is full*, plain searches are not slower: 24 / 31 ms, against 25 / 41 with it idle
  (20,000 titles: 52 / 73 against 52 / 76; held back: 116 / 199 against 120 / 192). Those who asked it waited 6.8 seconds.
- *The first index* took 98 seconds for 2,000 titles, 408 held back, and 761 for 20,000. Searches work meanwhile.
- *The daily copy.* With 20 viewers and a copy every 3 seconds, a copy took at most 0.1 s (20,000 titles: 0.6). What was
  asked meanwhile took at most 35 ms (178), about as long as without one.
- *Stopping* with about 20 viewers waiting ended with exit code 0 within 2 seconds, and no confirmed change was
  lost. In one of these three runs, a request that had arrived but was not yet read was cut off; that is fixed since.

What it found, now fixed: grouping the library into themes stopped everything for up to 26 seconds with 20,000 titles, and
now goes on in small parts. The built-in models worked on the server's only thread, so everybody waited for each text that was
learned; on the server they have threads of their own now. One viewer's write waited for the searches of others, which now
have two connections to the database apart from it. What a viewer may see is looked up again before it runs out, and not
after every reading of an unchanged library. Stopping let questions wait for a turn until they were cut off after 8 seconds; now they
are answered without the language model.

What it does not show: how fast the owner's PC is. Held back is not an old i5, and there is no factor between the two.
Memory was not limited, Jellyfin and ripping were not running beside it, Windows was not tried, and no video was played.
The mock's own time is in the first request. The figures for the PC come from running `pnpm load` there. What limits one process
is its one thread for everything but models and database: more viewers at the same moment need item 7.

**7. More than one process, last.** For setups larger than one machine. `JELLYMIND_SERVER_ROLE` is
`api`, `worker`, or both (today's behaviour, and the default). Any number of `api` processes answer
requests behind a load balancer; plain round robin is enough, because a request needs nothing from
the one before it. Exactly one `worker` reads the library, makes embeddings, sorts genres and names
themes. It is the one that holds a lock in Postgres, so when it dies another takes over. The others
read the library again from the database when the worker says it changed. Stopping a process lets
its requests finish first. A process told to be only `api` or only `worker` will not start without
a Postgres address; a DuckDB file stays the default for one process. There is no role for converting
video: Jellyfin does that (item 5). What is in place for
this already: sign-in that is tied to no process, the index on Postgres, and places at the AI
server that processes share through Postgres (item 1). Items 2 and 3 work the same on both
databases.
One thing a single process already settles and several would not: on Postgres each write takes whichever
connection is free, so two writes of one viewer could arrive in the other order and the older value would
stay. The store now sends one viewer's writes, and those to one channel, one after another in the order they
were asked for. Between processes nothing keeps that order yet. Found by the first CI run against a real
Postgres server, 2026-12-30.

Built 2026-12-31. On GitHub's machines, against a real Postgres server, the first run passed: one
worker and two `api` processes behind a round-robin stand-in, the worker killed and frozen, a change in
the library, a stop with requests under way, and the short load test with two processes.

- *The lock* is one row, good for 20 seconds by the database's clock and renewed every 5. Its holder
  stops itself 15 seconds after the last renewal that worked. The others look every 2 seconds, so a
  worker that died is replaced within 25 seconds, and one that was stopped properly within about 2.
- *A worker that lost the lock without noticing* cannot write: every takeover raises a number, and each
  write to the index checks its own number in the same transaction. A takeover waits for a write that
  is under way.
- *Noticing a change.* Titles, vectors, themes and genres each have a version, raised with the change
  and looked at every 2 seconds. A notice that is missed would be lost; a look that is missed is made
  up for by the next. A change in the library showed at both `api` processes after 6 to 9 seconds.
- *The order of writes.* Each write of a viewer or to a channel takes a number from the database when
  it arrives and replaces only what has a lower one; deleting goes by the same rule. A "delete all"
  keeps its number too, for each viewer and kind, and rows with a lower one count as deleted when they
  are read, without a migration or another statement. The last case is closed since 2027-01-01: the
  very first write of a row, held up at one process while deleting that same row finishes at another
  (adding to Watch later and taking it off at once). Deleting rows by id now leaves a mark for those
  that are not there yet (a column `early`, added when the store opens), and a write numbered before
  the mark cannot go over it. A mark is about 310 bytes and is forgotten after an hour; each process
  tidies at its first such delete and then at most once an hour, without blocking anyone. Deleting
  1,000 rows that are not there takes 5.4 ms instead of 0.9 ms. DuckDB has one process and needs none
  of it.
- *Starting together on a new database.* Found on GitHub on 2027-01-01, where a test that had passed
  by luck of timing failed: the first process to ask made the lock's row, and several asking at the very
  same moment on a database that never had one collided on the row's second unique column, so one of
  them stopped with an error instead of following. The row is now made with its table, in the step
  that lets only one process at a time set the database up, with term 0 for "nobody ever had it", and
  taking the lock is a plain update of it. A test asks with eight connections at once on 40 new schemas;
  against the old code it failed on GitHub in 15 of the 40 with that error, and passes with the new.
- *Both roles on Postgres* takes the lock too and works only when nobody else does, so after a crash a
  single process may wait up to 20 seconds before its background work goes on. It answers meanwhile.
- *A worker* opens its port for `/health` and `/v1/status` only. On Postgres it finds and names themes
  by itself. `/v1/status` says the role and who holds the lock; the machine's name only to administrators.
- *Kept by each process:* who a token is and what they may see (5 minutes), the pace and pauses at
  the AI server, usage figures, the log and the stop request, so each process on one machine has a
  settings folder of its own. Limits for a viewer are counted in the database and can be passed by a
  little when requests arrive together, as before.
- *Take a process out of the balancer before stopping it.* Stopping one that still gets requests was
  not tried. The README has the setup, with a few lines for nginx that were not run.
- *Faults this found*, fixed: a failed reading of the vectors was remembered until the library was read
  next; a database connection that hung was waited for without end; opening the store locked a table
  even with nothing to make; two processes writing and deleting rows of one viewer could block each other
  for good. And one more, with one process too: a change in the library between the start of a reading
  and the opening of Jellyfin's socket was not noticed until the next reading, up to 15 minutes later.
  The server now listens first and reads afterwards; being told of a change during a reading makes one
  more afterwards, and so does a connection that comes back, at most every 5 minutes. A socket that is
  refused does not hold the reading up, and one that gives no answer does for 3 seconds.

Two limits this cannot remove: Jellyfin is one server, and stays the ceiling for how many streams
are served; and the owner's AI server answers so many questions at a time and no more.

## 5. Desktop app

The full design is in [design/design-plan.md](design/design-plan.md), with the visual system in
[design/DESIGN.md](design/DESIGN.md). In short: a familiar hero-and-rows streaming layout, with
rows chosen and named for the viewer, genres as a first-class destination, and a dedicated
Finish watching row for movies.

**Prompt-first UI**

- The prompt bar is home: always reachable (Cmd/Ctrl+K), hold a key to talk.
- Below it is a canvas of shelves built from the plan. With an empty prompt: Continue Watching,
  Next Up, Recently Added, and "because you watched X" from vector similarity.
- The plan is visible as editable chips (genre, year range, unwatched). The model's reading of the
  prompt can be seen and corrected without retyping.
- Each result says why it matched (title, cast, overview, similar to X).
- Commands act immediately, with an undo toast when the match was not certain.
- The same prompt works inside the player: skip intro, change subtitles, what else is this actor in.
- Every card and detail page has a save button; saved titles live in My list (section 3.4).
- Collections and playlists from the server have their own pages. A playlist plays as a queue, in
  order or shuffled, which is also how channel-style playlists play.
- Classic library browsing stays available as a fallback.
- Navigation is built on a focus model from day one, so the TV port is a restyle and not a rewrite.

**Playback**

- **The library is mostly DVD rips, which Chromium cannot play.** Counted on 2026-12-26:

  | | Files | Play in Chromium as they are | Video is MPEG-2 |
  |---|---|---|---|
  | Movies | 358 | 0 | 348 |
  | Episodes | 2,512 | 344, plus 113 HEVC where the machine supports it | 1,827 |

- **So the app converts on the viewer's machine.** It reads the original file from Jellyfin (a
  plain read) and runs ffmpeg locally, using the machine's hardware H.264 encoder and AAC audio.
  The server converts nothing. Files Chromium can play go straight to `<video>`; when only the
  audio is a problem, the video is copied untouched.
- Proven on macOS (Apple silicon) in Phase 0 for MPEG-2, interlaced MPEG-2, VC-1, H.264 and
  HEVC: under a second to first frame, from the start or midway, with at most one dropped frame.
- ffmpeg reads through a loopback address inside the app, which checks the request against the
  read-only guard and adds the credential, so the credential is never on a command line.
- Seeking restarts ffmpeg at the new position. The original file is read from Jellyfin in pieces of at
  most 8 MB, so a paused film does not hold a connection the server would drop.
- Direct play of an MP4 started in 1.4 seconds in Phase 1. The 10-second start sampled in Phase 0 has
  not come back.
- The packaged app carries its own ffmpeg (section 6.8). While developing, the machine's is used when
  `scripts/build-ffmpeg.sh` has not been run. On Windows it is built the same way, with the encoder that
  is in Windows (`h264_mf`); on GitHub's Windows machine it converted the test video and the packaged app
  played to the end. The Linux app has none of its own and uses the machine's (section 6.8).
- The desktop app never asks the server to convert: it keeps `allowTranscode` off.
- Text subtitles inside the file are drawn by the app. Most subtitles here are DVD images, which ffmpeg
  draws into the picture locally. Subtitles in separate files are not supported yet.
- Trickplay thumbnails, media segment skip buttons, progress reporting.
- An mpv backend for full direct play (HDR, passthrough audio, ASS subtitles) is an optional
  Phase 7 item, for quality rather than to make files play.

Core runs in an Electron utility process so indexing never stalls the UI.

### 5.1 Console, tasks and agents

- **Console.** A page to type or speak a job for playlists and collections, or to make a channel. A job typed or spoken in the
  search box goes there too.
- **Tasks.** Each job becomes a task that shows what it did and exactly which titles would come and go.
  Nothing is changed until the viewer saves it. A reply corrects it or goes on from there. When it is saved,
  the changes are worked out again on the lists as they are at that moment.
- **Reading a job.** Fixed patterns first, which are instant and need no model. A language model, if there is
  one, gets what they do not cover and may try three times. It can only suggest the same steps as the
  patterns, and the same rules refuse what is not allowed. Titles are always found by JellyMind's own search,
  so a model cannot add one that is not in the library.
- **Agents.** A finished task can be kept as an agent, which does the same steps again every day, when titles
  are added, or on request. It updates the lists it made instead of making new ones. It asks before saving,
  unless told otherwise, and then it may only add, take out and reorder in its own lists. Finding nothing never
  empties a list, and if its list is deleted it switches itself off.
- Agents run while the desktop app is open. Running them on the JellyMind server would need a sign-in kept
  there, and is left for later.

## 6. Phases

Each phase ends in something usable. Phases 4, 5 and 6 need only Phase 2 and are independent of
each other and of Phase 3.

| # | Phase | Delivers | Done when |
|---|---|---|---|
| 0 | Foundations and spikes | Monorepo, CI, server configuration, the read-only guard and its spec test, the mock Jellyfin server with a small synthetic library for everything that writes, the fake AI provider for tests. Spikes (read-only against the live Jellyfin server, inference-only against the AI server): playback in Electron; DuckDB FTS + vectors in a packaged Electron build; WebSocket auth on 12.x; JSON-schema output from the AI server's chat model; the embeddings contract, once the AI server has an embeddings model | The spikes pass with zero non-allowlisted requests sent to the live server, and section 8 decisions are settled. The embeddings spike may carry over to the start of Phase 2 if the model is not there yet |
| 1 | Desktop baseline | Login (password and Quick Connect), home with Finish watching, Continue watching and Recently added, genre hub and genre pages from Jellyfin data, favourites and My list, collection and playlist pages read from the server after the review in section 3.4, a play queue, detail pages, playback with subtitles, audio tracks, resume, progress reporting, the local overlay for read-only mode | Against the live server in read-only mode: a DVD-rip movie and an episode play end to end with seeking, converted locally where needed, and the request log shows reads only. Collections list and open with reads only, and so do playlists if a safe read exists. Against the mock: sign-in works, reported progress changes what Finish watching and Continue watching return, and saving a title changes My list |
| 2 | Core with DuckDB | Contracts, store interface and conformance suite, DuckDB store, sync including collection membership, embedding pipeline, `/v1/search`, similar titles, embedded mode, eval harness with about 50 golden queries from a real library | Typed prompts return hybrid results in the app; More like this uses embeddings; benchmark gate on latency and relevance is met |
| 3 | Postgres and remote mode | Postgres store, standalone server and Docker image, token auth, permission-filtered hydration, embedded/remote switch in settings | Both stores pass the conformance suite and score within tolerance on the eval set; a restricted user never sees a restricted item |
| 4 | Recommendations and home | Taste profile, library clustering and naming, home row composer with reasons, rows built from favourites, collections and playlists, themes in the genre hub, Not interested | Held-out watch history and held-out favourites reappear in top picks at the target rate; every personalised row shows a reason; themes pass a human review |
| 5 | Prompt intelligence | Fast-path grammar, QueryPlan, planner, refinement, plan chips, play/resume/next-up intents, favourites, collection and playlist filters, progressive results | Intent eval set passes its threshold; commands work without an LLM configured |
| 6 | Voice | STT proxy, push to talk, vocabulary biasing, transcript correction, in-player voice commands | Spoken prompts for a test list of awkward titles resolve to the right items |
| 7 | Desktop release | Packaging, signing, notarisation, auto-update, onboarding, settings, error and offline states, accessibility. The Gemma notice, terms and use restrictions (section 4.9). Optional mpv backend | Signed installers for macOS, Windows and Linux |
| 8 | Mobile | Expo app on shared packages, native player, platform speech, remote Core only | iOS and Android builds with search, voice and playback |
| 9 | Fire TV | 10-foot UI with D-pad focus, Quick Connect login, native player, voice input approach, Appstore submission | Running on a real stick of each targeted OS |
| 10 | Deeper AI (stretch) | Subtitle and scene search that jumps to the timestamp, model-generated mood tags per title, multiple servers | — |

Mobile and Fire TV both require Phase 3, since they only work against a remote Core. Before them
comes the server at scale (section 4.11), since a television and a phone are more viewers on one
server.

### Titles under more than one genre

A title is listed under Jellyfin's genres and under those JellyMind adds. Nothing is written to Jellyfin.

- **From tags.** A fixed list of tags that name a genre ("space western", "musical"). Works without a
  model. On the owner's 396 titles it adds 67 entries on 61 titles.
- **From the language model.** One question per title, in the background: how strongly does it belong
  to each genre it lacks? 7 of 10 or more counts. Needs a chat model. About 10 seconds a title on the
  owner's server, once, kept until the title's entry changes. It stops for a minute whenever the
  viewer asks something. A plain "which other genres fit?" missed what scoring each genre finds.
- Added genres carry the spark on the title page, count in search, filters and home rows, and are left
  out of the text for the embeddings model, so nothing is learned again.
- **By hand**, built 2026-12-31 on the desktop. "Change genres" on a movie's or show's page takes a genre
  away, whoever put it there, adds one of the library's other genres, and puts back what was taken
  away. A genre the viewer added shows a person and is named "added by you". By hand wins: tags, the
  model and a later change in Jellyfin neither bring back what was taken away nor remove what was
  added, and taking away is remembered even for a genre the viewer added themselves. The changes
  count in filters, genre pages, home rows, channel rules and boundaries, searches and console
  requests, and are in neither the index nor the text for the embeddings model. Settings has "Genres
  you changed" with the number of titles and a way to clear them, with Undo.
  - *Where it is kept.* They are the viewer's own, beside the ratings: a file `genres` on a device
    alone, rows of a new kind `genres` in `viewer_rows` on a JellyMind server, on DuckDB and Postgres,
    without a migration. At most 100 genres a title. Nothing goes to Jellyfin.
  - *Order of updating.* Read from the code, not tried: a server older than this refuses `genres` rows,
    so a change is not saved, and the first takeover from a device that has such changes fails. The
    server is updated before or with the apps.
  - *Limits.* "More like this", recommendations and theme names that come from the index still go by
    the library's genres. The Fire TV app has no controls for it, and its channel search by
    description does not count genres changed by hand.
  - *A fault this found*, in every kind the server keeps for a viewer: when one device made a change and
    another took it back, the first never heard of it and kept showing its own, because the server was
    back at the version the first device knew. A device now forgets the version after a change of its
    own.

### Browsing

Movies, Shows, genre pages and theme pages have a sidebar: watched, first letter, decade, rating,
runtime and genre. Several values of one kind mean any of them, except genres, where a title must
have all. Each value shows how many titles it would leave. Rating ranges end with their upper
number: 7.0 is in "6.1 – 7". Titles are filed without "The", "A" or "An", as they are sorted. Every
sort runs both ways, with titles that lack the value last. Choices last until the app closes.

### Channels

A channel is not a playlist. The viewer chooses what it starts from, and it fills itself, in random
order, and never ends. There are three kinds:

- From shows: one or more shows or movies to start from. The channel adds the shows and movies that are
  enough like them, 24 at most, and may stay small. "Add titles like these" can be turned off, and then
  only the chosen titles play.
- From rules: movies, shows or both, genres (any or all of them), decades, ratings and runtimes.
- For you, made from what is being watched and never stored: "Now watching" with the shows in progress,
  and up to three "More like" channels, each started from one title that at least two others are like.
  "Keep this channel" saves one.

**What may join.** A title has to be inside the boundaries of the titles the channel starts from, however
like them it is:

- Animation, horror, documentary, reality, game and talk shows, news, war, western, music, sport and
  children's titles join only where a starting title is one too. Where all of them are, only such titles
  join. These are the server's own genres. Only animation also counts from tags.
- At least one genre is shared with a starting title.
- Parental ratings are read as four audiences: young children, family, teens and adults. A title joins
  from the audiences of the starting titles, or one step beside them. An unknown rating keeps nothing off.

It also has to stand out. Each starting title is compared with the whole library by the meaning index, and
another joins when it is 1.5 standard deviations closer than the average. "How close" in the editor sets
this: Close is 2, Normal 1.5 and Wide 1. Starting titles take turns in adding one. In a library that is
mostly of one kind few titles stand out, so its channels are small. Without the index, likeness is counted
from shared genres, rare words that both descriptions have, age and rating, with a least score of 0.5, 0.4
or 0.3 of 1.

The page of a channel lists all that is on it. "Not on this channel" takes a title off, and the editor puts
it back. Titles chosen by hand and channels from rules are not held to the boundaries.

What is on a channel is worked out each time, so new titles join by themselves and deleted ones leave.
Titles marked Not interested stay off, unless chosen by hand. Only movies and regular episodes play:
specials are left out, and so is a show that has nothing else. An episode without a season number counts as
a special beside numbered seasons, and as a regular episode in a show that has none: one such show in the
owner's library never had a turn before.

**Rotation.** Every title has one turn before any comes again, and each time round has a new order. A
show gives its next episode and starts again after the last. A channel remembers its place, and only
watching it moves that place. "Shuffle again" gives a new order. A channel set to "Only what I have not
watched" is the exception: it ends when all is watched.

**Guide.** The Channels tab opens on a schedule like that of cable TV: a row for each channel with what
is on now and the next few, each with its start and end time. The times say how long each part takes,
counted from now. Nothing is missed: a channel waits. The channel watched last shows how far in it is,
and the others keep the same titles in the same order until they are watched. Cards have a fixed least
width, so a narrow window shows three and a wide one five. Where a length is unknown, a movie counts as
100 minutes and an episode as 45. Pressing a card plays the channel from there. The page of a channel
shows the next six.

**Finding a channel.** The guide has a search box for a name or a description. The meaning index finds
the 12 best titles for the words, and a channel counts by how many of them are on it, less what its size
would give by chance. Its name and the genres of its rules count too. Each row says which titles made it
fit. Without the index the words themselves are looked for. Where no channel fits, one press starts a
channel from the best titles.

**From the Console.** "Make a channel like …", "make a 90s horror movie channel" and the like are jobs,
also in the prompt box and by voice. Without a language model, names of titles become what the channel
starts from, and genres, decades, "movies" and "shows" become rules. Other words are searched for, and the
best titles start the channel. A language model may work out the same step, and titles it names that are not
in the library are dropped and said. The task shows the name, what it starts from or its rules, how many
titles are on it and the first of them, and nothing is made until it is approved. "Play the comedy channel"
is not such a job. These jobs do not become agents that repeat.

"Rename the comedy channel to Laughs", "call my westerns channel Dusty Trails", "delete the Halloween
channel" and "I don't want the westerns channel any more" are jobs too, with or without a language
model. The task shows which channel and the new name, and nothing changes until it is approved. A
deleted channel has an Undo on its task. When more than one channel fits the name the task asks which,
and when none does it names the channels there are. "Delete all my channels" lists every name first and
leaves channels for everyone alone. Automatic channels, and channels for everyone made by someone else,
are refused in plain words, as on the channel's page, which has Rename beside Delete. A language
model's choice of channel is checked against the real ones.

Channels are kept on this device, one file per server and viewer, or on the JellyMind server when there is
one (section 4.11, item 3). Nothing is written to Jellyfin.

Left out: programmes that start at fixed times whether or not anyone watches, and choosing a channel's
titles by hand on the Fire TV app (it shows, plays, starts, renames and deletes channels, and since
2027-01-02 makes and changes them from rules).

Taking single titles off a channel, built 2026-12-31: "take X off the … channel", "remove X from the
channel …", "don't play X on …", and "put X back on …", for one title or several, with a model or
without one, shown for approval before anything is saved. They go on the channel's existing list of
left-out titles. An unclear title or channel becomes a question with choices; a misspelt name is matched
and the log says what it was taken for. A title the channel starts from stops playing and still shapes
what the channel finds, and the task says so. "Add X to the channel" only undoes an earlier take-off;
for anything else it points to the editor. Each programme in the guide has "Take off this channel" with
Undo, except on automatic channels and those the viewer may not change. The model's reading was tested
with scripted answers only. The short news line of a task names what was done to lists and to channels,
and counts them when there are more than two.

### Fire TV: what the Vega test app showed

`spikes/vega` ran on Amazon's virtual device (SDK 2.0.15159) against the mock server on
2026-12-27. A real stick has different video hardware, so the table must be repeated on one.

| Clip | Plays | Jumps |
| --- | --- | --- |
| MP4, H.264 + AAC | Yes | Yes |
| MP4, HEVC + AAC | Yes | Yes |
| HLS, H.264 + AAC | Yes | Yes |
| MKV, H.264 + AAC | Yes | No: carries on from where it was, wherever the file's index sits |
| MPEG-2 converted to MP4 while sent | Yes | Not tried; the desktop app starts a new conversion at the new time |
| H.264 + AC-3, in MKV or MP4 | No: never starts, and gives no error | |
| MKV, MPEG-2 + AC-3 | No: error 3 | |

What follows for the real app:

- Something must convert video and sound for the stick. Jellyfin does (decision 24, and section
  4.11 item 5, which also lists what the player has to do). MKV needs at least repackaging so that
  jumps work.
- The player refuses `http://` addresses without telling the app, unless the manifest lists them under
  `[network-traffic-policy.cleartext] allowed-domains`. `fetch` is not affected. The app cannot
  know a home server's address in advance, so it needs `"*"` or HTTPS on Core; whether the
  Appstore accepts `"*"` is unknown.
- Failures can be silent, so the app needs its own time limit on starting.
- Arrows, select, back, menu, play, and both skip keys arrive, and focus moves by itself.
- The JavaScript engine lacks `TextDecoder`, `structuredClone`, `toSorted` and `Map.groupBy`.
  Shared packages need replacements for the ones they use.
- Not answered: microphone access.

### Fire TV: the app, first piece

`apps/vega`, built 2026-12-30 and run on Amazon's virtual device against the mock Jellyfin and a JellyMind
server on the same machine. Not yet on a real stick: the package for it builds, and was never installed.

What it does: the viewer types the JellyMind server's address (the port may be left out), the app asks which
Jellyfin stands behind it and checks that the server at that address is that one. Sign-in is by Quick Connect
code, shown at once, or by name and password, with read-only on unless turned off. Home has the desktop's
rows from the same code, with their reasons. A film's page and a show's page have what the desktop's have:
seasons, episodes, progress, My list, Watch later, More like this. A playlist or collection opens as a grid.
Back goes back, and leaves the app only from the top of Home. When Jellyfin is away at the start the viewer
stays signed in and the app tries again. Search, Channels, My list and See all came after (see "Fire TV: search, channels and My list"), and
rating, "Not interested" and watched marks after that.

How it is built:

- *Its own packages.* Vega pins its own React Native and React, so `apps/vega` stands outside the pnpm
  workspace with a lock file of its own, and reads `packages/` in place. `node apps/vega/typecheck.ts` checks
  its types; the root lint and unit tests cover it.
- *One copy of the logic.* `packages/viewer` now holds what both apps do with a viewer's library: reading it
  from Jellyfin into cards, what is kept on the device or the JellyMind server, Watch later, local lists, and
  the place on a channel. It was moved out of the desktop app, which uses it from there.
- *What the engine lacks* is far more than the test app showed: `TextDecoder`, `structuredClone`, `crypto`,
  streams, `Event`, iterator helpers, the copying list methods, `groupBy`, most of `AbortSignal`,
  `Promise.withResolvers`, `URL.canParse`. Only what the shared code uses is supplied, in one place loaded
  first, and a test fails when shared code starts to use another.
- *`URL` is a safety matter.* React Native's own accepts any text and lists query values wrongly, which
  would break the rules every Jellyfin request passes. A standard one replaces it.
- *The keyboard* opens as soon as a text field has focus, so a field exists only while typing. It offers
  "press and hold the microphone to say words", so speaking into any text field may come for free on a real
  stick. Not tried: the virtual device has no microphone.
- *Pictures.* PNG and JPEG only. Gradients are drawn as SVG.
- *The device test* (`node apps/vega/test/device.ts`, or `--tv` with the test picker) builds the app, starts
  the virtual device without a window, walks from connecting to signing out with the remote's keys, and saves
  a picture of each screen. Vega's own tools take no pictures of the virtual device, so the emulator
  underneath is started with its picture service, on this machine's own address and for that request alone.

### Fire TV: the player

Built 2026-12-30, on the virtual device against the mock. Play and Resume play: from a film's page, an
episode, and the wide cards on Home (a poster opens its page; the remote's menu button opens a wide card's
page). The app asks Jellyfin how to play a title and gets the file as it is or Jellyfin's stream, jumps to
the place itself, and tells Jellyfin to stop converting after the player has stopped: on Back, at the end,
on an error, on signing out, and when the viewer leaves for Vega's Home. Arrows move 10 seconds and the
skip keys 30, quick presses are gathered into one jump, and the controls hide after 4 seconds. A title with
more than one sound track or subtitle offers the choice, which starts the stream again at the same place.
At the end the next episode, or after a film a similar one, starts after a countdown of 10 seconds that can
be skipped or called off, from the same code as on the desktop. An account that may not convert, and a
video that never starts within 30 seconds, get a plain message and a way back. "Start over" is on a film's
page when there is a saved place.

Progress: with read-only off, start, progress every 10 seconds and stop are reported to Jellyfin, the start
only once the picture really moves. With read-only on, Jellyfin gets only the question how to play, and the
place is kept as the desktop keeps it. A stream that ends long before the title does counts as a failure,
not as watched.

What Vega's player does, found while building:

- *It sends request headers, but puts a backslash before every quote,* and Jellyfin then cannot read the
  sign-in. The app gives the player the same header without quotes, which Jellyfin's parser reads. Checked on
  the owner's Jellyfin with two reads on 2026-12-30: both forms are accepted. So a file plays as it is with
  no token in its address.
- *It writes the address of a stream piece that fails into the device's log,* and that address holds the
  viewer's token. Seen when a conversion was broken on purpose (40 lines); none in a normal run. The app
  cannot stop that short of building stream addresses itself, which it must not. The README's command for
  reading the log takes the token out before it reaches a file. Whoever can read the stick's log can read a
  token after a failed stream.
- *It follows a redirect and takes the sign-in header along* to another host. The client's own requests do
  not carry the header along, but used to accept the stranger's answer, and a redirect of the sign-in passes
  the password on. Now an answer from another address than the one asked is refused, and the app asks for
  the first bytes of a file itself before the player gets its address. Not prevented: a server that
  redirects only the sign-in itself, or a file only after that check. Both need a Jellyfin server that
  misbehaves on purpose.
- A jump before the player knows the title's length is lost, so the app waits for that.
- Some failures give no event at all, hence the time limit.
- Letting go of Select also presses the button on the page behind, which reopened the player after Back
  until that was caught.
- The SDK's command to start an app ends a running one first. The device test comes back to the app with
  `vlcm launch-app`, and the app keeps its place.

Not verified: anything on a real stick (speed, 4K, HDR, surround sound, the remote). Subtitles drawn into
the picture: the right track is asked for, but the mock draws none, so none were seen. The screen reader
and the focus after an episode from Home were dealt with later (see the two sections below).

To check on the stick first: a file that plays as it is, a converted film with a subtitle, and leaving in
the middle of one. The README has the steps, under "Try it on your Fire TV stick".

Open, and to settle before the app is used daily:

- *The sign-in is not encrypted.* Vega gives JavaScript no lasting keystore, so the viewer's Jellyfin token is
  in the app's own storage, which other apps cannot read but which is plain. A small native module around
  Vega's keystore would be the safe way. The password is never kept. Looked at again on 2027-01-02: SDK
  2.0.15159 has a keystore for native code only, and the npm packages for secrets are missing for Vega or
  need a key that would lie beside the data. So it takes a small C++ module of our own (a key that cannot
  be exported, encrypting and decrypting the saved sign-in, moving the plain one over) and proof on a
  real stick. Not built.
- *Redirects.* Vega follows them whatever the app says, so the client's "follow none" cannot be enforced
  there. Answers from another address than the one asked are thrown away, for the JellyMind server and
  for Jellyfin, and the app says why. Settled on the virtual device on 2027-01-02, with the mock sending
  a request on to another port of the same host (another host name is untried): a read is followed
  without the token. A sign-in with a password that is answered with a 307 does pass the password on;
  the app refuses the answer, but the password has arrived. Little more is lost by that, since the server
  that redirected had the password already. Asking with an empty sign-in first would prevent it, and is
  not built.
- *Cleartext* is allowed for every address, as a home server's cannot be known in advance. Whether the
  Appstore accepts that is unknown.

**Testing throughout**

- Store conformance suite: the same tests run against DuckDB and Postgres.
- Tests that write run against the mock Jellyfin server (section 3.3), which validates every
  request against the pinned Jellyfin OpenAPI spec. No real Jellyfin server is written to.
- Read-only integration tests and the eval sets run locally against the configured live server.
  CI cannot reach it, so CI runs everything against the mock and the fake AI provider.
- `scripts/env-test.sh` checks the configured addresses and credentials with GET requests only.
- The read-only guard has its own test against the full OpenAPI spec (section 3.2).
- Relevance and intent eval sets, rerun on any change to ranking, prompts or embedding model.
- Playwright end-to-end tests on the packaged desktop app.
- `node scripts/pick-tests.ts` picks the tests a change can have broken, from the packages and their
  imports and a table of rules. Work is done in batches and followed by what it picks; `--all --run`
  is the full round, at the end. The run on the real library and the installer start only when asked.
- Tests stay off the screen of whoever works on the computer (since 2027-01-01, after the owner could not
  work for the windows that kept coming up). The desktop tests start the app through `test/unseen.cjs`:
  its window is made unshown and can not be shown, macOS is told the app may never come to the front, a
  copy of Electron marked as having no Dock icon is used, sound goes nowhere, and the system's questions
  and error dialogs are answered or printed. A window shown in any other way ends the test. The page
  still draws and plays as if visible, and every part passes that way. The Fire TV walk already ran
  without a window and now runs without sound. `JELLYMIND_TEST_SHOW=1` shows everything; the release runs
  on GitHub set it, so a visible window stays tested there. Nothing of this is in the shipped app.
  Checked by asking macOS several times a second which app is in front and which windows and sounds
  there are: none from a test in some 9,000 samples; a flash shorter than the gap could be missed.
  Builders run nothing that opens a window, and window tests run once per batch of several pieces.

### Fire TV: search, channels and My list

Built 2026-12-30, on the virtual device against the mock and a JellyMind server on the same machine.

- *Search.* One text field and a grid. The words are read as on the desktop, by the JellyMind server's
  `read`, `plan` and `find`, and the page says which kind of search it was. What the television has read
  already is shown at once, the server's answer replaces it, and a longer request goes to the language
  model after a longer pause. A new text gives up the search still running. While the server is away, has
  not read the library, or has no index, titles, genres and descriptions are searched on the device, and
  people only for titles whose page was opened: finding more would be a new kind of Jellyfin request.
- *Channels.* The guide has a row per channel with what is on and the next three titles with their start
  and end times. Select plays the channel from its place and goes on by itself with the player's
  countdown; the place is kept as on the desktop. Channel search is the desktop's. "Start a channel from
  this" on a film's or show's page saves a seed channel, once. Renaming and deleting came later (see
  "Fire TV: the leftovers"), and the rule editor after that (see "Fire TV: the second batch").
- *My list.* What was saved, Watch later in its order, the playlists made in JellyMind and the
  collections. Jellyfin's own playlists cannot be listed with a viewer's sign-in, on any app.
- *See all* ends a Home row of more than six titles and opens it as a grid.
- *Focus* goes back to the card that was played or changed, or to where it went.

One copy of the logic: `ChannelService`, the reading of a prompt, and the questions to the JellyMind
server (`RemoteIndex`) moved from the desktop app into `packages/viewer`, with their tests. The desktop
keeps its status watching and Home on top.

Nothing new is asked of Jellyfin. New from the television are questions to the JellyMind server on routes
the desktop already uses, so search text goes only there. A channel's place that cannot be saved is
logged by the error's name only. The viewer's token was in none of the device's log lines after a walk
that played films and channels.

Not verified: a real stick, the keyboard's microphone, a search through a language model on the
television (unit tests only, the test stand has none), and channels shared by other viewers. Not on the
television then: the desktop's narrowing chips, "make a channel from this search", rating, hiding and
marking watched (the next section has most of these). An automatic "More like" channel can leave the guide between visits, as on the desktop.

### Fire TV: ratings, watched marks and the screen reader

Built 2026-12-30, on the virtual device against the mock.

- *A title's page* has Play or Resume, Start over, My list, Watch later and More. More holds five stars
  (the same star again takes the rating back), "Mark as watched" or "not watched", "Not interested" or
  "Suggest again", and "Start a channel from this". On an episode's page the rating and "Not interested"
  are its show's. All of it is the desktop's code, with the desktop's meaning: a show is marked watched
  without a question, and read-only keeps everything on the JellyMind server.
- *Account* lists the titles left out, to bring them back, and has "Clear watch history", which asks
  first and says where it clears: with read-only on, on the JellyMind server only; with it off, in the
  viewer's Jellyfin account for all devices, one request per title, and not to be undone. It clears
  everything at once; single titles are the desktop's.
- *Search* shows the parts it understood, such as "Under 2 hours", and Select takes one away. Narrowing
  by more words came on 2027-01-02 (see "Fire TV: the second batch").
- *The screen reader (VoiceView).* By Amazon's Vega documentation: everything that takes the focus has a
  label, a role and a hint, and messages, errors, what the player does and the countdown are announced.
  Seen on the virtual device: Vega's text banner showed the right words for Home, cards, a title's page,
  the stars, the menu, the search field, guide cells, the player with its tracks, and the countdown, and
  with VoiceView on its frame follows the focus. Not verified: speech itself (the virtual device has no
  voice), the hints, the order of announcements and what interrupts what, the keyboard on the screen, and
  the announcement of a player's error.
- *A fault in the player, found on the way.* Many presses of Right or Fast-forward in a row could hang it,
  and once the television ended the app: Vega's player makes every jump it is told to, one after another,
  at about 3 seconds each. Now it gets one jump at a time and then only the newest, and a video that
  stands still in its last second counts as finished. The walk presses Right 34 times and must reach the
  end. Jumps may take other times on a real stick, so this is to be tried there.

Nothing new is asked of Jellyfin. Marking watched and clearing the history send the requests the desktop
sends, only with read-only off.

A pick's reason, seen in a picture of this walk and wrong on the desktop too: a title that is saved, rated
or in a playlist of the viewer's, and not watched, could be picked and named as its own reason, and any
such title was said to have been "watched". Now a pick is never its own reason, and the words say what
the viewer did: watched, saved, started, rated, or that it is in their playlists.

A Home row that was left goes back to its start after a moment, so it no longer shows only its "See all"
card. Coming straight back, or back from a film or a page, keeps the card. "Make a channel from this search"
and taking single titles out of the history came later (see "Fire TV: the leftovers"), the rule editor
for channels after that.

### Fire TV: the leftovers

Built 2026-12-31, with two small things on the desktop (the microphone sounds and the news of tasks, noted
under "Listening to the app with VoiceOver").

- *A channel from a search.* "Make a channel from this" stands beside the search text once something was
  found, and opens the new channel in the guide. It starts from the titles that fit the words best, or
  from the first four found when none does; episodes and titles marked "Not interested" start nothing.
  The same search does not make a second channel: one with the same starting titles is opened instead,
  whatever its name. The draft is the desktop's (`channelFor` in `packages/app-logic`). Without the
  JellyMind server the button stays and says that it could not be saved.
- *Another name, or the end, for a channel.* The viewer's own channels have a narrow "…" at the end of
  their row in the guide; automatic channels and other viewers' have none. It opens a page with the
  name and "Delete channel". The question names the channel and says where it goes from (all the
  viewer's devices, or everyone on the server for a shared one). After a delete the focus is on the
  channel now in that place, or on the search field when none is left.
- *One title out of the watch history.* The account page has "See watch history", a page the television
  did not have. Select asks before a title goes, a show with all its episodes; the menu button opens
  its page. The question is the one for clearing everything, from one place (`logic/questions.ts`): it
  says honestly whether only the JellyMind server forgets, or Jellyfin too and for good. The focus then
  is on the title now in that place.
- *A page that comes back without what had the focus* now gives it to its first item, so the remote
  never stands on nothing.

Checked on the virtual device with the mock: 117 pictures, the full round passed. Before that, one of
the builder's three walks went wrong in the new guide steps: four presses of Right seemed to do nothing
and a later picture had no focus. It did not happen again, with or without extra logging, so it is either
keys lost by the virtual device or a rare focus fault in the guide. **If the guide ever ignores the remote
on the real stick, look there first.** The walk no longer depends on which title is suggested that day
(it failed when the day changed, UTC).

Not verified: the new buttons by VoiceView (they have spoken names, and are not in the walk's spoken
part), and all of it on a real stick. The rule editor and narrowing lists by text came in the second
batch, below.

### Fire TV: a web browser inside the app, tried

The owner asked on 2026-12-31 whether the Fire TV app could hold a browser, to watch YouTube and other
sites without changing apps. Tried the same day in a throwaway branch (`worktree-agent-ae2ff709dff200fca`,
commit 8384079, not merged), on the virtual device only. Pictures in `out/web-spike/`.

- *It can be put in.* Amazon's `@amazon-devices/webview` 4.0.5 (Chrome 144) builds, installs and shows
  pages inside JellyMind. The D-pad moves between links, Fire TV's keyboard types into a page, and Back
  goes back in the page and then to the app, if the app calls it. Cookies survive a restart.
- *YouTube* is not refused. It shows the phone layout stretched over the television, without a visible
  focus mark; search works. `youtube.com/tv` is not given to this browser.
- *Video is the open question.* On the virtual device every H.264 and VP9 video larger than a thumbnail
  stops after 3 to 5 frames, on YouTube and on plain test clips alike, while JellyMind's own player plays
  the same kind of file there. So it is the web view's decoder on the virtual device, and only a real
  stick can say whether YouTube is watchable.
- *A page can take the app down.* After one stalled video the app's picture froze until it was started
  again (seen once), and a page that draws a video onto a canvas closed the app, twice out of two.
- *What is missing* and would be ours: an address and search entry, site tiles and bookmarks, a bar
  with back and reload, a script in each page for a focus mark, for "Go" to send a form and for larger
  text, a pointer moved by the D-pad, media keys for the page's video, forgetting sign-ins (cookies are
  shared by everyone on that television), parental limits. About 2 to 3 days. No popups, uploads or
  downloads; some sign-ins use popups.
- *Not tried:* any sign-in, any paid service, protected video (the docs name Widevine and PlayReady,
  the virtual device has software Widevine only), the screen reader in pages, memory on a stick (the
  app went from about 107 MB to over 200, with another 160 for the page).

Next, when the owner has the stick in hand: install the trial's package, open Web, youtube.com, play one
video. If it plays, a small version is worth building; if it stalls as here, the idea is dropped.

Made ready for that on 2027-01-02: the trial was brought up to main on a local branch, `trial/fire-tv-web`
(8377dbd, not for merging, and the one to install; 8384079 is the older state). Its test build had asked
an address of the virtual device's host for scripts to run and told it of every page; that is taken out,
since on a home network the address could be anyone's. Two packages lie in `out/stick/` on the Mac that
built them: the app, and the app with the trial. They have the same app id. Put one over the other with
`vega device install-app` and `launch-app`: the sign-in and the server's address stay, in both directions
(tried on the virtual device). `vega run-app` takes the old app away first, and the sign-in with it, so
it is only for the first install; the README said otherwise until then. No video was played.

Seen twice on the virtual device, 2026-12-31, both times while other heavy work ran on the same Mac: back
from the page that renames or deletes a channel, the guide had no focus, and the walk's next keys went
elsewhere. Alone on the machine the walk passes. Either the walk's fixed waits are too short on a busy
machine or the guide can lose the focus; to look at with the stick in hand.

The cause was found on 2027-01-02, and it could have happened on a slow stick (next section).

### Fire TV: the second batch

Built 2027-01-02, when the owner asked for the open Fire TV things; on the virtual device with the mock,
146 pictures in the walk.

- *Channels from rules, with the remote.* "New channel" is in the guide's head and on the empty guide,
  and "Change what is on it" on the page of an own channel. Lines for name, type, genres (any of or all
  of), leave out, year, rating, runtime, only what I have not watched, and for everyone; a channel that
  fills itself has add titles like these, how close, leave out, unwatched and for everyone. The count and
  the posters follow every change before saving. A channel without a name is called after its rules, a
  line with only one possible value is hidden, and Back leaves without saving and says so. The words and
  choices of the rules are shared with the desktop (`packages/app-logic/src/rules.ts`). Choosing titles by
  hand stays on the desktop.
- *What a channel leaves out* is in the guide's row ("5 titles · Not Romance"), in its spoken name and on
  its page.
- *Search with things left out.* "Not Romance", "Not with Mara Voss" and "Less dark" show and can be taken
  away. What the server did not honour is named ("Could not leave out …", proven by a unit test only).
- *Narrowing by more words.* "Narrow these down" stands beside search results of more than 3 titles and in
  lists and "See all" pages of more than 6, with chips and, in lists, "Show all". When narrowing fails,
  what was found stays. The server sends at most 60 titles, and the page says so.
- *The guide without a focus,* seen three times on a busy machine, had three causes: the focus was sent
  for only about 1.2 seconds and then given up; a key pressed meanwhile cancelled it; and the "Loading…"
  cell was replaced while it had the focus, so the ring showed and no direction key led away. The guide
  now keeps trying until the focus lands and the cell stays the same one, and every page checks four
  times a second and gives a lost focus back. The walk waits for the ring in the picture, not for a time.
- *Faults the walk found and that are fixed:* Down went to "Delete channel", the guide's first cell went
  dead while loading, and Down skipped the chips.
- *The walk* has parts that run alone (`--only rules`, `--only row`, `--only redirects`). On a Mac on
  battery it has to run under `caffeinate -i`: idle sleep broke one run.

Only a real stick can show: whether the focus holds at its speed and whether the check is noticeable, how
the editor reads from a couch, typing with the real keyboard or by voice, and how VoiceView speaks the
new pages (the walk has no spoken pictures of the editor or of narrowing).

### 6.1 Phase 0 results

| Item | Result |
|---|---|
| Read-only guard, spec test, mock server, fake AI provider, CI workflow | Built; all tests pass, and CI runs them on every push |
| Live read test (`pnpm live:smoke`) | Passes. Only GET requests sent. All posters and media files are safe to fetch |
| WebSocket on 12.x | Connects with the API key |
| Playback in Electron (`pnpm spike:playback`) | Works with local conversion, section 5. The window's own blocked requests never reached the mock |
| DuckDB in a packaged Electron app (`pnpm spike:package`) | Works on macOS, in a utility process, with the full-text extension shipped in the app. On 10,000 items: text query 15 ms, exact scan of 1,024-dimension vectors 14 ms |
| JSON-schema plans (`pnpm spike:planner`) | 8 of 8 valid, section 4.5. A small sample; Phase 5 has the real eval |
| Embeddings contract | Replaced by the built-in model (section 4.9). The AI server route is tested against a stand-in only, until the server has an embeddings model |

### 6.2 Phase 1 results

| Item | Result |
|---|---|
| Against the mock (`pnpm e2e`) | Passes: password and Quick Connect sign-in, save, genres, search, playback, seeking, subtitles in step, resume, next episode, collections, playlists, arrow keys. Read-only mode sent no writes |
| Against the live server (`pnpm live:app`) | Passes in read-only mode. Opens in under 3 seconds. A DVD-rip movie starts in 1.2 s, seeks in under 1 s, shows picture subtitles and reaches its end. An episode plays as it is. Collections and playlists open. 308 requests, all GET |
| Not covered | Packaged app, Windows, Linux, files whose subtitles are separate, and every write to a real Jellyfin server |

### 6.3 Phase 2 results

| Item | Result |
|---|---|
| Store interface, DuckDB store, conformance suite | Built. The suite is `packages/store/src/conformance.ts`; DuckDB passes it |
| Core | Sync by content hash, background embedding that resumes, one index per embedder, hybrid search with reasons, similar titles. Runs in its own process inside the desktop app. If it stops, the app falls back to plain word matching |
| Search eval (`pnpm eval`), 382 movies and shows | Descriptions: right title in the top 5 for 88% of 73, first for 63%. Exact titles 100% first, titles with a slip 99%, people 100% |
| Weight of full text | 0.05 next to meaning. At 0.25 and above, descriptions fell below the gate. The range from 0 to 0.1 is within the noise of 73 queries |
| Speed | About 30 ms a search with the model, on movies and shows only |
| Live server, read-only (`pnpm live:app`) | 2,802 titles read. Search by meaning is usable after 27 seconds on first run; episodes take a few minutes more. 410 requests, all GET |
| Not covered | The description queries were written by the AI server's chat model, not by a person. The owner's own searches can be added in `.eval/searches.json`. The HTTP routes of section 4.7 come with the server in Phase 3 |

### 6.4 Phase 4 results

| Item | Result |
|---|---|
| Built | Taste profile, Top picks, "Because you watched/saved" rows, themes with names, Next in a collection, Hidden gems, Watch again, Not interested with undo, themes on the Genres screen, a reason for every recommended row. Taste is worked out in the app and sent with each question; Core does not keep it |
| Playing on | A similar movie starts 10 seconds after a movie, the next episode after an episode, and a similar show after the last episode. Back leaves the wait. Asked for by the owner on 2026-12-26 |
| Held-out history (`pnpm eval:taste`) | Of the 6 most recently finished titles, hidden from it, 4 came back in the top 24 of 343. Picking by rating finds 0, chance 0.4. Six titles is a small sample |
| Held-out favourites | Not measured. The owner has 2 on the server, too few |
| Themes | 20, holding 379 of 384 titles. The AI server's `fast` model named all of them. Without a chat model they are named by genre and decade |
| Not covered | The owner's review of the themes |

`JELLYMIND_LLM_MODEL` is empty in the owner's settings, so the app uses genre names until it is set to `fast`.

The eval data comes from the owner's library, so it stays in `.eval/` on this machine and out of git.

Left from Phase 1 for the phase that supplies them: AI themes, match reasons and Not interested (Phase 4), the
prompt as more than a search box (Phase 5), voice (Phase 6, now built), and trickplay thumbnails. The Who's
watching screen is skipped: one connection is one viewer.

### 6.5 Phase 5 results

| Item | Result |
|---|---|
| Built | Prompts read into a plan by rules first, and by the language model only when words are left over. Each part of the plan is a chip that can be removed. Follow-ups that narrow the results, a panel of genres, recent prompts and examples, "play …" and "continue …", and typed commands in the player (`/`) |
| When it acts | Only on Enter, never while typing. A guessed name is announced as the closest match |
| Rules alone (`pnpm eval:prompts`) | 44 of 44 invented prompts, 0.3 ms each (28 before things could be left out) |
| With the AI server's `fast` model | 34 of 36 at first. It missed "a short one before bed, nothing scary" and "a detective show, but not too dark", because a plan could not say what to leave out. Since it can (section 4.5): 46 of 47 on 2027-01-01, both of those right; the one miss was "put that ferry movie on". The model was asked for 18 of the 47. With people to leave out, later that day: 52 of 52 |
| Time for the language model | 4 to 8 s for one request, 12.6 s median with three at once (13 s median and 35 s at the slowest in the run of 2027-01-01). Results from the rules show first and are replaced only when the model reads something different |
| Read-only check on the live server | Passed, reads only |
| Not covered | Prompts written by the owner. The 36 were invented together with the rules, so real prompts will do worse |

### 6.6 Phase 3 results

| Item | Result |
|---|---|
| Built | Postgres store, `apps/server`, sign-in with the Jellyfin token, limits per viewer, a switch in the app's Settings, a Dockerfile, CI jobs for a real Postgres and for the image |
| Shared store tests | Both stores pass all 14. Postgres ran as PGlite: real Postgres with pgvector, compiled to WebAssembly |
| Search eval, DuckDB and Postgres | Descriptions in the top 5: 88% and 88%. Titles, people and similar titles: the same. Median 25 ms and 16 ms, without the model |
| Full text alone | Descriptions in the top 5: 59% and 56% |
| Restricted user | Never gets a hidden id from search, similar titles, named titles, recommendations or themes, nor by naming ids or claiming to be somebody else |
| Real library | The server read all 2,806 titles, reads only |
| Not run | Docker does not work on the development Mac. The image's steps were run by hand and the result started; the image itself and a Postgres server are first tested in CI |

- Set `JELLYMIND_DATABASE_URL` to use Postgres, in the server or directly in the app. The app then keeps
  each viewer's index in a schema of its own.
- Themes, prompts read by the rules and the total count come from the whole library. A theme that is
  mostly hidden from a viewer is left out.

### 6.7 Phase 6 results

Measured with invented titles spoken by the Mac's own voices, which are clearer than real people in a
living room. `pnpm eval:voice` repeats it. The second set was not used while tuning.

| Spoken | Tuning set | Second set | Second set, uncorrected |
|---|---|---|---|
| "Play ..." with an awkward title | 56 of 60 | 53 of 60 | 44 |
| "Something like ..." | 30 of 30 | 27 of 30 | 19 |
| "Movies with ..." | 29 of 30 | 26 of 30 | 12 |
| Conditions, such as "unwatched comedies from the 90s" | 8 of 8 | 8 of 8 | 7 |

- Descriptions are not mistaken for titles: 85 of 85 left alone. Reading a sentence takes about 60 ms.
- Counts move by one or two between runs, because the voices do.
- The app test speaks into a stand-in microphone: it starts a movie, finds titles by description, and skips
  forward in the player.
- Not tested: real voices, accents, a noisy room, and a speech model on the owner's AI server, which has none.

### 6.8 Phase 7 results so far

| Item | Result |
|---|---|
| Built | `pnpm package` makes a disk image for Macs with Apple's processors: 333 MB, 671 MB installed. Icon, menu, licences, and AI server settings in the app |
| Checked | `pnpm package:check` runs all the app tests against the packaged app, with no settings, no PATH and nothing else installed. All pass |
| ffmpeg | Built from source by `scripts/build-ffmpeg.sh`, LGPL, 20 MB. It can only talk to the app: file access is compiled out |
| Hardened | The packaged app cannot be started as a plain Node program or with a debugger, and does not run if its code was changed |

- macOS asks for Local Network access before the app can reach a home server. It keeps the answer by an id inside the
  program, which is the same in every Electron app, so the first package was refused without the question ever
  being asked. `package.ts` now gives the app its own id. App tests cannot catch this: they connect to the same
  machine, and programs started from a terminal use the terminal's permission. Check it by opening the app from Finder.

Still to do before a public release:

- **Signing and notarisation** need an Apple developer account. Until then macOS warns about a downloaded copy, and
  it has to be allowed in System Settings, under Privacy & Security. Auto-update on macOS needs signing too.
- **A licence for JellyMind itself.** The owner's choice. It must pass on the Gemma use restrictions (section 4.9).
- **Intel Macs, Windows and Linux: packaged on GitHub since 2026-12-31**, by `.github/workflows/release.yml`,
  on a tag such as `v0.1.0` or a push to a branch named `release/…`. Each system packages itself, starts the
  packaged app against the mock, plays videos to their end and searches, and only then keeps its files. A tag
  also puts them in a draft release, which a person publishes. Nothing is signed. The runs pass on all four
  (last on 2027-01-01); nobody has opened one of these files on a real computer.
  - *Windows:* a .zip and an installer (Inno Setup, for one person, no administrator), which the run
    installs, starts and removes. Its ffmpeg is built in MSYS2 from the same source and with the same
    limits as the Mac's. `DirectML.dll` and `dxcompiler.dll`, which come with ONNX Runtime for graphics
    cards, are left out: nothing uses them, and the run fails if they come back. Windows N editions lack
    the encoder, and a video that needs its picture converted fails there with the general message.
  - *Windows and Microsoft's Visual C++ runtime:* ONNX Runtime needs it, version 14.44 or later (a unit test
    reads the version and the five file names from ONNX Runtime's own files). It is not shipped. The
    installer reads the version from the registry and, where it is missing or older, says so with
    Microsoft's address and asks whether to go on; installed silently it asks nothing. The app says the
    same once at start and in Settings, when the index did not start and the files or the version are not
    there. Neither downloads or runs anything. Without it the app plays and finds titles by the words in
    their titles and descriptions; search by meaning, recommendations and speech are missing. Shipping
    Microsoft's files inside the app would spare people the step and means accepting Microsoft's terms
    for passing them on; the owner decided on 2027-01-01 to keep pointing to Microsoft. Not seen: a real PC without the runtime (that the
    index stops there is expected, not observed), the installer's question on screen, a really old runtime.
    Seen on GitHub's Windows, which has 14.52: the installer finds it, and reports it missing when told to
    look under a key that does not exist; the app shows its message when told to look in an empty folder.
  - *Linux:* a .tar.gz, without an ffmpeg. No encoder for H.264 is at once LGPL, free of outside libraries
    and independent of the hardware, so the app uses the machine's, and says what to install when there is
    none. Without a keyring the sign-in is not kept, and the form says so. Started with its sandbox in the run.
  - *Intel Macs:* a .dmg, with ONNX Runtime 1.23.2. GitHub drops its Intel Macs in 2027 and Homebrew no
    longer supports them, so this one has about a year unless it is built elsewhere.
  - *Not checked on any of the three:* the microphone, a real Linux keyring, how the window looks, and the
    README's words about SmartScreen and Gatekeeper.
  - *What the runs found.* Making the disk image can fail with "Resource busy" on a busy Mac, and is now tried
    again. An episode twice did not reach its end on the Intel machine, the slowest of the four. Looking
    for it found two faults for everyone. Each jump in a converted video left the old conversion running
    until the browser tidied up, up to three at a time; the player now lets go of the old one at once. And
    the player's controls hid three seconds after it opened, even when no picture had come yet, so a click
    where the position bar had been paused the video instead; they now stay until the first picture. A
    test holds the video back for five seconds to keep that so, and a failed test says where the player
    stood, whether its controls were shown, what a click landed on and what ffmpeg last said. Also fixed:
    the font licences would have been missing on Windows, ONNX Runtime's licence text was not shipped, and
    the app claimed macOS 13 on Apple's processors where its runtime needs 14.
  - *Licence texts of ONNX Runtime:* its MIT licence and Microsoft's notices for the software inside it, as
    published at the tag of each version (1.31.1, and 1.23.2 for Intel Macs; the two differ). Each package
    carries the notices of its version, `licences/sources.txt` has the addresses and checksums, and
    packaging stops when a new version has none.
  - *A sign-in that failed once:* on 2027-01-01 the end-to-end part with a JellyMind server failed at its
    first sign-in on this Mac, with "The configured username is not a user on this server", and passed
    alone right afterwards. The message only comes when another name than the mock's was sent. The likely
    cause, inferred and not proven: the owner's typing landed in the test's window, which then still took
    the keyboard, between filling the form and signing in. The window no longer takes it, the test now
    checks the three fields before signing in, and a failed sign-in says what the form held and what the
    mock was last asked (no password or key).
  - *The models in the packaged app:* each run now requires the search model to have covered every title and
    the speech model to answer. Windows and both Macs let a voice of the system say "play night ferry",
    and the model heard it; Linux has no voice and hears a tone.
- Listening to the app with VoiceOver. The review itself was done on 2026-12-30, as far as the tree
  Chromium builds and the keyboard show:
  - No control was without a name before it. What was wrong was focus that fell to nothing after most
    page changes, removals and closings, names that said too little, and changes nobody was told of.
  - Now a new page puts the focus on its heading and Back returns to the card the viewer came from, the
    window's title follows the page, one announcer reads notifications, results, task states and what the
    player does, a notification with Undo stays 12 seconds and Command+Z (Ctrl+Z) undoes it, cards say
    year or time left, watched and the reason, and menus, the track list and the "clear history?"
    question hold the focus and give it back.
  - A fault for everyone without a mouse: moving the player's position with the keyboard changed the
    number and never the film. It seeks now.
  - The end-to-end part `screen-reader` keeps it so: it fails on a control that takes focus without a
    name or with one that says nothing, a picture without words, an unnamed heading, dialog or group,
    more or less than one main part and one first heading, and a control only a mouse reaches.
  - It cannot tell how VoiceOver sounds, whether it says too much, or whether an announcement is cut off.
    Colour contrast and reading subtitles aloud were not looked at. "Listening" is not announced when the
    microphone opens, as the microphone would hear it; since 2026-12-31 a short sound says it instead, and
    another when it closes (Settings, "Speaking", "Microphone sounds", on by default; listening starts
    only after the first has ended). News of a task that ends, fails or needs an answer is announced on
    every page, once, and of an agent only what went wrong or needs an answer. How the sounds sound, and
    whether a real microphone still picks up the first, nobody has heard. To try by ear
    first: moving the position in a film, the messages over a film's sound, and the countdown at its end.

### 6.9 Console results

| Item | Result |
|---|---|
| Plain reading of jobs | Create, add, take out, keep, rename, delete and sort, several in one sentence, without a language model |
| With the owner's `fast` model (`pnpm eval:jobs`) | 20 of 20 invented jobs that the plain reading does not cover or should refuse, 6 of them written after the instructions were settled. About 2.6 seconds each |
| Against the mock | Playlists and collections made, changed and deleted through the app; nothing sent before approval; nothing at all sent in read-only mode |
| Against the live server, read-only | A list made on this device from the real library. 403 requests in the whole check, all GET |

Changing lists on a real server has not been tried: tests write to the mock only. Watch the first time
it is used with read-only mode off.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Fire TV is splitting into Vega OS (new sticks, React Native only, Appstore only) and Fire OS (existing sticks, Android) | React Native stack chosen for this reason. Vega ships first (decision 5). Thin clients keep a second TV app affordable. |
| Fire TV apps do not get the remote's microphone; Amazon routes it to Alexa | Spike in Phase 9. Candidates: voice dictation through the system keyboard, the phone app acting as microphone for the TV session, or Alexa Video Skills integration. Typed prompts always work. |
| Chromium cannot play most of this library | The desktop app converts locally with ffmpeg (section 5). A Fire TV or phone cannot, so it asks Jellyfin to convert (decision 24). That puts the work on the machine running Jellyfin, which for the owner is an old i5 that also rips discs: turn on its hardware encoder in Jellyfin's dashboard, and measure before counting on more than one stream. |
| Jellyfin API changes between versions | Use the official SDK, pin a minimum server version, run read-only tests against the live server, and re-pin the mock's OpenAPI spec when the server is upgraded. |
| The mock accepts a write the real server would handle differently | The mock validates against the real server's OpenAPI spec. Writes reach a real server only when the owner turns read-only mode off, and the first such run is watched. |
| The built-in speech model knows only English and was measured with synthetic voices | Try it with real voices. `JELLYMIND_STT_MODEL` moves speech to a larger model on the AI server |
| Index leaks items a user should not see | Results always pass through Jellyfin with the caller's token. Explicit test with a restricted user. |
| Reading collections or playlists makes the server write | No such request is sent until its path through the 12.4 source has been reviewed; the type-only query that is already known to be unsafe gets refused by the guard first (section 3.4) |
| SmartLists is not installed, or changes how it names lists | Nothing depends on the plugin. Its lists are ordinary playlists and collections; only the "Smart" tag would be lost |
| A private playlist reaches another viewer | Playlists and favourites stay out of the shared index and are read per viewer from Jellyfin |
| DuckDB limits: FTS rebuilds, single writer, experimental vector index | Rebuild after sync batches, Core owns the file, exact scan first with a benchmark gate. |
| Embedding model changes invalidate vectors | Model fingerprint stored; change triggers a resumable re-embed. |
| LLM adds latency and could send prompts off the network | Optional, never blocks first results, fast path and heuristics cover the basics. The default LLM is the owner's AI server on the local network; an outside provider is opt-in. |
| Development or a test writes to the live Jellyfin server | Read-only mode on by default, enforced by an allowlist in the single Jellyfin client, a network-level block in Electron, a spec-driven test, and everything that writes confined to the mock (sections 3.2 and 3.3). |
| Native modules in Electron packaging; React Native in a pnpm monorepo | Both proven in Phase 0 and early Phase 8 before feature work depends on them. |

## 8. Decisions

| # | Question | Assumed until told otherwise |
|---|---|---|
| 1 | Which embeddings API, model and dimension? | Settled: a small model built into JellyMind, with offloading to the owner's AI server when it has one (section 4.9) |
| 2 | Does "same box" mean the desktop machine, the Jellyfin server, or both? | Both: embedded in the desktop app, or Core beside Jellyfin with a DuckDB file |
| 3 | Is an LLM allowed for prompt understanding, and which one? | Yes, optional. Default: a chat model on the owner's AI server, so prompts stay on the local network. Still open: which of its model names to use. Claude through the Anthropic API is an opt-in alternative |
| 4 | Which speech-to-text endpoint? | Built in (Moonshine base), with the owner's AI server first when `JELLYMIND_STT_MODEL` is set |
| 5 | Fire TV: Fire OS sticks, Vega sticks, or both? | **Decided:** Vega first. Fire OS later, if wanted. The owner has the newest Vega stick |
| 6 | Electron or Tauri for desktop? | Electron |
| 7 | Minimum Jellyfin version? | 12.x only |
| 8 | In read-only mode, may the live server be asked to transcode? | Not by the desktop app, which reads the original file and converts it locally. A Fire TV or phone may (decision 24) |
| 9 | In read-only mode, how does development authenticate? | Settled: an API key the owner created by hand, plus the username to read as. The sign-in routes are not called on the live server |
| 10 | Should the packaged app start in read-only mode? | Yes. It is a switch on the connect screen, on by default. A server that the environment settings mark read-only cannot be signed in to |
| 11 | How are features and tests that write exercised? | Settled: against the mock Jellyfin server (section 3.3). No real Jellyfin server is written to, and no throwaway Jellyfin container is used |
| 12 | How does the desktop app play files Chromium cannot? | Local conversion with ffmpeg, proven in Phase 0. The alternative is an embedded mpv player: better quality and no conversion, but harder to place inside an Electron window |
| 13 | Collections and playlists: use what the server has, or make them in JellyMind? | Settled by the owner: both. Lists are made and changed in the Console (section 3.4) |
| 14 | If making lists in JellyMind is wanted later, where do they live? | Settled: on the server when read-only mode is off, on this device when it is on (section 3.4) |
| 15 | Do titles saved in JellyMind become Jellyfin favourites? | Yes once read-only mode is off, so they appear in other Jellyfin apps. While it is on they stay on this device |
| 16 | Which model is built in? | Settled by the owner: EmbeddingGemma, for its search quality. 213 MB, under Google's Gemma terms (section 4.9) |
| 17 | With a JellyMind server, where do ratings, playlists and the Watch later queue live? | Settled by the owner: in JellyMind's own database, by Jellyfin user (section 4.11). Not written to Jellyfin |
| 18 | Who may make and change the server's channels? | Settled by the owner: any signed-in viewer makes one; its maker or a Jellyfin administrator changes or deletes it |
| 19 | What is a rating? | 1 to 5 stars, counted in recommendations. Assumed: the owner asked for rating, not for a scale |
| 20 | Which computer runs the JellyMind server for the Fire TV? | Settled by the owner: the micro PC that runs Jellyfin. Windows 11, 16 GB, an old i5, no Docker, and busy with ripping and other programs. The AI server is another, powerful machine that serves large language models only: no embeddings, no speech |
| 21 | How big a machine is assumed? | Settled by the owner: a small one. An enthusiast's server is one modest computer that does other things too, so the default is one JellyMind process with a DuckDB file and built-in models, taking turns and leaving room for the rest. Larger setups are scaled up to from there |
| 22 | Clustering? | Settled by the owner: later. What it needs is put in now: requests that need nothing from the one before, shared things (places at the AI server, a viewer's data, channels) behind interfaces with a one-process form and a Postgres form, and roles that can be split. Running several processes is built after everything else in section 4.11 |
| 23 | Replace Jellyfin with a server of our own, or put JellyMind inside it? | Settled by the owner on 2026-12-29: neither. Jellyfin stays the media server: it finds and names the files, converts what a device cannot play, and serves every other Jellyfin app in the house. JellyMind runs beside it as its own process, so one can stop or be updated without the other. Dropping Jellyfin would free a few hundred megabytes on a small machine and none of the work of converting video. What a viewer owns is kept by a neutral viewer and media server id, so another media source later needs no change to the tables |
| 24 | Who converts video for a Fire TV or phone, which cannot do it themselves? | Settled by the owner on 2026-12-29: Jellyfin. The device says what it can play and Jellyfin sends the file as it is, repackaged, or converted. JellyMind's server runs no ffmpeg and is not in the stream. The alternative was a converter inside JellyMind's server: a second ffmpeg competing with Jellyfin's on the same small machine, and a second place to set limits |
| 25 | Does the Windows app ship Microsoft's Visual C++ runtime, which its search model needs? | Settled by the owner on 2027-01-01: no. The installer and the app say when it is missing and point to Microsoft's download (section 6.8). Shipping the files would mean accepting Microsoft's terms for passing them on |
| 26 | When does the phone app start? | Settled by the owner on 2027-01-01: not yet. The smaller desktop and server items come first, and the phone app starts on the owner's word, best after Android Studio's setup is finished so that both systems are built together |
| 27 | When is the sign-in kept on the Fire TV encrypted? | Settled by the owner on 2027-01-02: after the TV app has run on the real stick. It needs a native module of our own around Vega's keystore, which only a stick can prove |
| 28 | Is the browser inside the Fire TV app built? | Settled by the owner on 2027-01-02: one video is tried on the real stick first, with the trial build. If it plays, the browser is built; if it stalls as on the virtual device, the idea is dropped |

## 9. References

- Jellyfin docs: https://jellyfin.org/docs/
- Jellyfin OpenAPI spec (stable, 12.4.0): https://api.jellyfin.org/openapi/jellyfin-openapi-stable.json
- Jellyfin codec support: https://jellyfin.org/docs/general/clients/codec-support/
- Jellyfin TypeScript SDK: https://github.com/jellyfin/jellyfin-sdk-typescript
- SmartLists plugin: https://github.com/jyourstone/jellyfin-smartlists-plugin and https://jellyfin-smartplaylist-plugin.pages.dev/
- Vega OS on all future Fire TV Sticks: https://www.aftvnews.com/amazon-confirms-all-future-fire-tv-sticks-will-run-vega-os-no-more-android-or-sideloading-on-new-models/
- Amazon developer year in review (Vega OS 2.0): https://developer.amazon.com/apps-and-games/blogs/2026/12/2026-year-in-review
- Fire TV search and voice: https://developer.amazon.com/docs/fire-tv/implementing-search.html
- DuckDB vector search extension: https://duckdb.org/docs/2.0/core_extensions/vss
