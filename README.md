# JellyMind

An AI-native client for Jellyfin 12. The plan is in [docs/PLAN.md](docs/PLAN.md).

## Run it

Needs Node 24, pnpm and, for now, `ffmpeg` on the machine (`brew install ffmpeg`).

```sh
pnpm install
pnpm model      # the built-in models for search and speech, 280 MB, once
pnpm app:mock   # an invented library; nothing leaves this machine
pnpm app        # your own server, from .env.local and secrets/; or the connect screen if none is set
pnpm server     # one index for every device, read from your server; see docs/PLAN.md 4.7
```

JellyMind starts in read-only mode: it changes nothing on the server, and keeps your list and
progress on this device.

The Console makes and changes playlists and collections: "create a playlist called Tonight with 5 unwatched
comedies". It shows what would change and does nothing until you save it. In read-only mode those lists stay on
this device. A finished task can be repeated by itself while the app is open.

My list has a History tab (also under Settings) with the movies and shows you watched or started. Narrow it to what was watched or added
lately, then choose what to clear. Cleared titles count as not watched and no longer shape recommendations. With
read-only mode off, this removes the marks from your server and cannot be undone.

Watch later is a queue, separate from the hearts: press Watch later on any movie, show or episode. Play all runs through it,
a show as the episodes you have left. Titles leave once you finish them. The queue stays on this device.

Speak instead of typing with the microphone button or the V key: tap to talk until you stop, or hold it
while you talk. Speech is read on this device, in English, unless `JELLYMIND_STT_MODEL` names a model on
your AI server.

The built-in search model is EmbeddingGemma, and the speech model is Moonshine (MIT). Gemma is provided under and subject to the Gemma Terms of Use
found at gemma.ai/resources/terms.

## Package it

```sh
pnpm package         # a disk image in out/, for Macs with Apple's processors
pnpm package:check   # runs the app tests against the packaged app
```

It builds its own ffmpeg first, which takes a minute or two, once. The app is not signed with a developer
account yet, so macOS warns before opening a copy that was downloaded.

## Check it

```sh
pnpm check      # types, lint, tests
pnpm e2e        # drives the app against the mock server
pnpm live:app   # drives the app against your server, reading only; prints counts, never titles
```
