# JellyMind

An AI-native client for Jellyfin 12. The plan is in [docs/PLAN.md](docs/PLAN.md).

## Run it

Needs Node 24, pnpm and, for now, `ffmpeg` on the machine (`brew install ffmpeg`).

```sh
pnpm install
pnpm model      # the built-in models for search and speech, 280 MB, once
pnpm app:mock   # an invented library; nothing leaves this machine
pnpm app        # your own server, from .env.local and secrets/; or the connect screen if none is set
pnpm server     # one index for every device, read from your server; see docs/PLAN.md 4.7. On Windows, see below
```

JellyMind starts in read-only mode: it changes nothing on the server, and keeps your list and
progress on this device.

The Console makes and changes playlists and collections: "create a playlist called Tonight with 5 unwatched
comedies". It shows what would change and does nothing until you save it. In read-only mode those lists stay on
this device. A finished task can be repeated by itself while the app is open.

It also changes your channels: "take Night Ferry off the harbour channel", "put Night Ferry back on the harbour channel", or renames and deletes them.
A title that is taken off stays off until you put it back. The guide has a button for the same on each programme.

"Change genres" on the page of a movie or show adds one of your library's genres to it, or takes one away. That is yours alone: it wins
over what Jellyfin lists and what JellyMind adds, counts in search, on genre pages and on channels, and is never sent to Jellyfin.
Settings clears all such changes at once.

My list has a History tab (also under Settings) with the movies and shows you watched or started. Narrow it to what was watched or added
lately, then choose what to clear. Cleared titles count as not watched and no longer shape recommendations. With
read-only mode off, this removes the marks from your server and cannot be undone.

Watch later is a queue, separate from the hearts: press Watch later on any movie, show or episode. Play all runs through it,
a show as the episodes you have left. Titles leave once you finish them. The queue stays on this device.

Speak instead of typing with the microphone button or the V key: tap to talk until you stop, or hold it
while you talk. A short sound tells you when it starts and stops listening; Settings turns the sounds off. Speech is read on this device, in English, unless `JELLYMIND_STT_MODEL` names a model on
your AI server.

Without a mouse: Tab and the arrow keys move, Enter chooses, Escape goes back, / goes to the prompt and Down from there to its ideas, and
Command+Z (Ctrl+Z on Windows) takes back what a notification offers to undo. In the player the space bar pauses, the arrow keys skip and change
the volume, M mutes and F fills the screen. Everything has a name for a screen reader such as VoiceOver, and messages that appear by themselves are
read out. It has not been tried by ear yet.

The built-in search model is EmbeddingGemma, and the speech model is Moonshine (MIT). Gemma is provided under and subject to the Gemma Terms of Use
found at gemma.ai/resources/terms.

## Running the server on Windows

The JellyMind server runs beside Jellyfin on the same PC. It reads your library from Jellyfin and changes
nothing there. Your ratings, genre changes, lists and channels are kept in its own database.

1. **Install Node.js 24 or newer** from [nodejs.org](https://nodejs.org), with the normal installer.
2. **Put JellyMind in a folder** such as `C:\JellyMind`: download it as a ZIP from GitHub and unpack it, or use `git clone`.
3. **Open a terminal in that folder** (right-click in it, "Open in Terminal") and run these, once. They work in PowerShell and in cmd.
   The second one downloads the search and speech models, 280 MB, and the third DuckDB's text search.

   ```
   npx.cmd -y pnpm@12.31.0 install --prod --frozen-lockfile --filter "@jellymind/server..."
   node scripts/fetch-model.ts
   node packages/store-duckdb/scripts/fetch-fts.ts
   node apps/server/src/manage.ts setup
   ```

4. **Fill in the two files** that `setup` names. They are in `%LOCALAPPDATA%\JellyMindServer`; paste that into Explorer's address bar.
   - `secrets.env`: an API key (in Jellyfin: Dashboard, API Keys) and the name of a Jellyfin user who sees everything.
   - `settings.env`: Jellyfin's address, which is right already when Jellyfin is on this PC. The rest can stay as it is.
5. **Try it**: `node apps/server/src/main.ts`. It says "JellyMind is listening", or what is missing. Ctrl+C stops it.
6. **Let it start with Windows**: right-click Start, choose "Terminal (Admin)", go to the folder with `cd C:\JellyMind`, and run
   `node apps/server/src/manage.ts install`. It then starts with the PC, also before anyone signs in, and comes back within
   a minute if it dies. It runs under your account without administrator rights, and Windows' firewall lets your home network reach it.

In the app, choose "Use a JellyMind server" and type this PC's address, such as `http://192.168.1.10:8765`. The app learns from it where
Jellyfin is. When it gets that wrong, set `JELLYMIND_JELLYFIN_PUBLIC_URL`.

Once it is installed, these need "Terminal (Admin)" too:

| | |
|---|---|
| `node apps/server/src/manage.ts stop` | Stops it properly. It stays off, also after a restart of the PC, until `start` |
| `node apps/server/src/manage.ts start` | Starts it again. After a change to the settings, use `stop` and then `start`. After a change of the port or the host, `install` again |
| `node apps/server/src/manage.ts remove` | Takes it out of Windows. The settings and the database stay |
| `node apps/server/src/manage.ts restore` | Lists the copies of the database |

**The log** is `logs\server.log` in the folder with the settings. It starts a new file at 2 MB and keeps three older ones.

**The copies.** Once a day the database, `jellymind.duckdb` in the same folder, is copied to `copies` beside it, and the last 7 are kept.
Another disk is safer: set `JELLYMIND_COPIES_FOLDER`. Do not delete the database to "start fresh": your ratings, lists and channels are in it.

To go back to a copy, run `stop`, then `restore newest` or `restore` with a name from the list, then `start`. The database that was there is kept
beside it, with `before-restore` in its name.

**To update**, run `stop`, replace the folder's contents with the new version, run the first three commands of step 3 again, and then `start`.

## More viewers than one process can take

For a home, one server process with its database in a file is the default and the right choice. It needs nothing else, and
[docs/PLAN.md](docs/PLAN.md), section 4.11, says how many viewers it was measured with. This section is for when that is not enough.

Several processes, on one machine or on many, can share a Postgres database with the pgvector extension. `JELLYMIND_SERVER_ROLE` says what each is for:

| Role | What it does | What it needs |
|---|---|---|
| `api` | Answers apps, and finds out about changes to the library within seconds of the worker. Start as many as you like | Postgres, Jellyfin, and the AI server if you use one. Gets requests from the load balancer |
| `worker` | Reads the library, learns it for the search, sorts genres and names the themes. One at a time does this, and any others stand by | The same. Answers only `/health` and `/v1/status`, so keep it out of the load balancer |
| `both` | The default: answers, and does the background work when no other process does | For one process, nothing more. With Postgres, several of these work too |

`api` and `worker` do not start without `JELLYMIND_DATABASE_URL`. Give every process the same version and the same settings, apart from the role, the host and the
port. Several on one machine need a folder each for their settings files, since the log and the way to stop them are there too.
With one worker and two that answer:

```sh
# On each machine, with JELLYMIND_DATABASE_URL, JELLYMIND_JELLYFIN_URL and the rest set as for one process
JELLYMIND_SERVER_ROLE=worker JELLYMIND_SERVER_PORT=8765 node apps/server/src/main.ts                              # machine 1
JELLYMIND_SERVER_ROLE=api JELLYMIND_SERVER_HOST=0.0.0.0 JELLYMIND_SERVER_PORT=8765 node apps/server/src/main.ts   # machines 2 and 3
```

In front of the two goes any load balancer that passes on HTTP. Apps are given its address. Each request may go to either process, in turn, so
nobody has to stay with one. It should ask `/health` now and then, leave out a process that does not answer, try the next one when a connection is refused, pass on the `Host`
header, let through bodies of 4 MB, and wait a minute for an answer. For nginx, where an app's address is `http://media.example:8765`:

```nginx
upstream jellymind { server 192.0.2.12:8765; server 192.0.2.13:8765; }
server {
  listen 8765;
  client_max_body_size 4m;
  location / { proxy_pass http://jellymind; proxy_set_header Host $http_host; }
}
```

**When the worker dies**, searches, ratings, lists and channels go on. Only changes to the library are not noticed. A second process with the role `worker` (or
`both`) takes over within 25 seconds, and within a few seconds when the first one is stopped properly. Without a second one, start it again; nothing is lost. The log of each
process says who does the background work, and so does `/v1/status`.

**To update or stop one that answers**, take it out of the load balancer first and then stop it. It ends the requests it has, for up to 8 seconds.

**Copies** of a Postgres database are not made by JellyMind. Ratings, lists and channels are in it, so back it up as you do your others.

## Try it on your Fire TV stick

For a stick with Vega OS, Amazon's newer system. Older ones run Fire OS and cannot start this app. You need a Mac with
[Amazon's Vega tools](https://developer.amazon.com/docs/vega/latest/) and an Amazon developer account (free), with the stick on the same home network,
and the JellyMind server running beside Jellyfin. `<stick>` is the stick's address: Settings, My Fire TV, About, Network.

The build was tried, and on Amazon's virtual Fire TV also `run-app`, `install-app`, `launch-app` and the log command. The menus, `devmode`,
`connect` and anything on a real stick were not, as none was at hand: they are from
[Amazon's](https://developer.amazon.com/docs/vega/2.0/developer-mode) [pages](https://developer.amazon.com/docs/vega/2.0/vda-over-tcpip) and the
tools' own help.

**Is the package built already?** Then leave out step 1, and in step 4 use its file instead of `apps/vega/build/…`: `out/stick/JellyMind-tv.vpkg` is
the app, and `out/stick/JellyMind-tv-with-web-trial.vpkg` the same with a [web page trial](#the-web-trial). They are on the machine that built them and not in Git.

1. **Build it**, in this folder:

   ```sh
   source ~/vega/env
   npx -y pnpm@12.31.0 install
   npx -y pnpm@12.31.0 install --frozen-lockfile --dir apps/vega
   npx -y pnpm@12.31.0 --dir apps/vega run build
   ```

2. **Turn on developer mode, once.** On the stick: Settings, My Fire TV, About, then press the middle button seven times on the stick's name.
   Go back, open Developer options, then Developer Mode, then Continue. It shows a code that is good for five minutes. On the Mac:

   ```sh
   vega devmode login                       # gives an address and a code to sign in with, in the browser
   vega devmode enable-device --code <code>
   ```

   The stick restarts.
3. **Let it be reached over the network, once.** On the stick: Settings, My Fire TV, Developer options, Connection Mode, "Use standard port 5555",
   Continue. It restarts again. While this is on, use the stick only in a network you trust; choose USB there to turn it off.
4. **Connect, install and start:**

   ```sh
   vega exec vda connect <stick>:5555
   vega device list                         # the stick should be in it
   vega run-app apps/vega/build/armv7-release/vega_armv7.vpkg com.jellymind.tv.main -d <stick>:5555
   ```

   For a newer version, build again and put it over the old one. `run-app` would take the old one away first, and the sign-in and server address with it:

   ```sh
   vega device install-app -d <stick>:5555 -p apps/vega/build/armv7-release/vega_armv7.vpkg
   vega device launch-app -d <stick>:5555 -a com.jellymind.tv.main
   ```
5. **In the app**, type the address of the JellyMind server, not Jellyfin's: that of the PC it runs on, with port 8765 unless you changed it, such as
   `192.168.1.10:8765`. Then sign in with the code, or with your Jellyfin name and password. It starts in read-only mode, like the other apps.

### The web trial

To find out whether YouTube can be watched inside the app. Install the app first and sign in. Then put the trial over it. Your sign-in stays:

```sh
vega device install-app -d <stick>:5555 -p out/stick/JellyMind-tv-with-web-trial.vpkg
vega device launch-app -d <stick>:5555 -a com.jellymind.tv.main
```

- **Open it:** Web, the last in the menu on the left, then `https://www.youtube.com/`. The page does not show where you are. Press Down once and Select,
  and the keyboard opens. Type a title, then "Go". On the results, Down, Down, Left and Select start the first video.
- **Play it for a minute.** Does the picture keep moving? Is there sound? On the virtual Fire TV every video stopped after a few pictures, so this is the question.
- **Press Back** until you are in JellyMind again. Does that work, also while the video plays? If the picture freezes, start the app again with the last line above.

To go back to the app without it, use the same two lines with `out/stick/JellyMind-tv.vpkg`.

### What is in it

**In the menu on the left**, besides Home:

- **Search.** Select opens the keyboard, whose microphone button also takes speech. The page says which kind of search it was: while the JellyMind
  server is away, only titles, genres and descriptions are searched. What it understood stands above the results, such as "Under 2 hours": Select takes
  that part away. "Make a channel from this", beside what you typed, makes a channel of titles like those it found, and "Narrow these down" keeps only those
  that fit more words.
- **Channels.** What each channel plays now and next. Select plays it, and it goes on with the next title by itself. To make one, press
  "New channel" and choose its type, genres and what to leave out, or search for something, or open the page of a movie or show, then "More" and "Start a
  channel from this". At the end of the row of a channel of yours is a button to rename, change or delete it. Titles are picked by hand on the computer.
- **My list.** What you saved, your Watch later queue in its order, and your playlists and collections. To take something off, open it and press the same
  button again. Jellyfin does not let a signed-in app list its playlists, so of those only the ones made in JellyMind are here.
- **Account.** Who is signed in, the titles you are not interested in (open one to have it suggested again), your watch history (Select takes a title out of it, the menu button opens
  its page), "Clear watch history", and signing out.

**On a title's page**, "More" holds your rating (press the same star again to take it back), "Mark as watched" and "Not interested". Something you are not
interested in is no longer suggested, but search still finds it. In read-only mode JellyMind keeps all of this itself, and Jellyfin is not changed.

A longer row on Home ends in "See all". On a wide card there, Select plays it and the menu button opens its page.

**With a screen reader**: hold Back and Menu together to turn VoiceView on or off. The app has words for everything you can reach, and for messages that
appear by themselves. It has not been tried by ear on a real stick yet.

**If something fails**, run this, do it again on the stick, and stop with Ctrl+C:

```sh
vega exec vda -s <stick>:5555 shell loggingctl log -f | sed -lE 's/((ApiKey|api_key|Token)=)[^&, ]*/\1removed/g' > jellymind-tv.log
```

The `sed` part takes out the key to your Jellyfin account, which Vega's own player writes down with the address of a video that fails. The log still
names your servers' addresses, so look through it before you give it to anyone.

## Package it

```sh
pnpm model           # once: the models, which are packaged with the app
pnpm package         # makes the files below in out/, for the system it runs on
pnpm package:check   # packages the app and runs the app tests against it
```

| System | Files in `out/` | To start it |
| --- | --- | --- |
| macOS 14 or later, Apple's processors | `JellyMind-<version>-darwin-arm64.dmg` | Drag JellyMind to Applications |
| macOS 13.4 or later, Intel | `JellyMind-<version>-darwin-x64.dmg` | Drag JellyMind to Applications |
| Windows 10 or later | `JellyMind-<version>-win32-x64-setup.exe` and `….zip` | Run the installer, which needs no administrator. Or unzip, and run `JellyMind.exe` |
| Linux | `JellyMind-<version>-linux-x64.tar.gz` | Unpack, and run `JellyMind/JellyMind`. See below |

Each is made on its own system. The Windows installer needs [Inno Setup 6](https://jrsoftware.org/isinfo.php); without it only the `.zip` is made.

On macOS and Windows it first builds its own ffmpeg, which takes a few minutes, once. On Windows that needs [MSYS2](https://www.msys2.org) in
`C:\msys64`, whose package manager then fetches the compiler. On a Mac with an Intel processor, install `nasm` first (`brew install nasm`), or
large videos will be slow.

**The app is not signed**, because that takes a paid account with Apple and Microsoft. A copy that was downloaded is stopped the first time:

- macOS says that it could not check JellyMind for malware. Choose Done, open System Settings, Privacy & Security, scroll down and choose
  Open Anyway.
- Windows shows "Windows protected your PC". Choose More info, then Run anyway.

**On Windows** search by meaning, recommendations and speech need Microsoft's Visual C++ runtime, version 14.44 or later. Most computers have it,
because other programs brought it. Where it is missing, the installer says so and lets you go on or stop, and the app says so when it starts and in
Settings. Nothing is downloaded for you: get it from Microsoft, at <https://aka.ms/vc14/vc_redist.x64.exe>, and start JellyMind again. Until then it
plays your videos and finds them by the words in their titles and descriptions.

**On Linux** the app uses the ffmpeg of the machine, with its x264 encoder. Without it most videos do not play, and the app says so.
Install it with your package manager, for example `sudo apt install ffmpeg`. If the app does not start and names `chrome-sandbox`, as on
Ubuntu 24.04 and later, give that file the rights it needs:

```sh
sudo chown root:root JellyMind/chrome-sandbox && sudo chmod 4755 JellyMind/chrome-sandbox
```

To stay signed in, it needs a keyring such as GNOME Keyring or KWallet. Without one it asks again each time.

GitHub makes the files for all four (`.github/workflows/release.yml`): on a push to a branch named `release/…` they are kept with the run for two
weeks, and a tag such as `v0.1.0` also puts them in a draft release, which you publish yourself.

## Check it

```sh
pnpm check      # types, lint, tests
pnpm e2e        # drives the app against the mock server
pnpm live:app   # drives the app against your server, reading only; prints counts, never titles
```

The tests that drive the app stay off your screen: no window, no icon in the Dock, no sound, and the keyboard stays with what you are doing.
The same goes for the virtual Fire TV. To watch one, put `JELLYMIND_TEST_SHOW=1` in front of the command. Only tests know this switch; the app itself does not.

Only what a change can have broken:

```sh
pnpm pick                    # what to run after the changes since the last tested commit, and why
pnpm pick --run              # runs it, except what needs your server (--live), makes the installer (--package) or needs Amazon's tools (--tv)
pnpm pick --files a.ts b.ts  # what a planned change would need
pnpm pick --mark             # after committing what passed: count from this commit
```

The rules are in `scripts/pick-tests.rules.ts`. A new package, folder or screen needs a line there, and a test says so when it is missing.

The Fire TV app has its own dependencies and lock file, and needs [Amazon's Vega tools](https://developer.amazon.com/docs/vega/latest/) to build:

```sh
npx -y pnpm@12.31.0 install --frozen-lockfile --dir apps/vega
node apps/vega/typecheck.ts     # its types; `pnpm check` covers its lint and unit tests
node apps/vega/test/device.ts   # builds it, walks through it on the virtual Fire TV against the mock server, and saves a picture of each screen in out/vega. Needs ffmpeg; about 12 minutes. With "--only pages": just search, channels and My list; "--only own": ratings, watched marks and history; "--only spoken": what the screen reader is given
```

How many viewers the server can take:

```sh
pnpm load                                  # 2,000 invented titles; 1, 5, 20 and 50 viewers; about 8 minutes
pnpm load --titles 20000                   # about 20 minutes, most of it learning the library
pnpm load --small                          # held back as far as this machine allows. It says what that means
pnpm load --short                          # a minute, as in CI
pnpm load --processes 2                    # two processes that answer and one for the background work, on the Postgres server in JELLYMIND_TEST_DATABASE_URL
pnpm load --help                           # the rest: viewers, time, the speed of the AI server, keeping the database
```

It starts the mock Jellyfin, a stand-in for the AI server and the real server by itself, with everything in a temporary folder, and takes no
address, so it cannot reach your servers. The figures are printed and written to `out/load.json`. It ends with an error when a request failed,
a confirmed change was lost, or a viewer was shown a title they may not see. The results so far are in [docs/PLAN.md](docs/PLAN.md), section 4.11, item 6.

Several server processes on one database, one of which is killed and one frozen: `node apps/server/test/several.ts`, also with a Postgres server for tests in
`JELLYMIND_TEST_DATABASE_URL`. It makes a database of its own there and drops it again. Without that address it is skipped, and CI runs it.
