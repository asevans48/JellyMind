# JellyMind

An AI-native client for Jellyfin 12. The plan is in [docs/PLAN.md](docs/PLAN.md).

## Run it

Needs Node 24, pnpm and, for now, `ffmpeg` on the machine (`brew install ffmpeg`).

```sh
pnpm install
pnpm model      # the built-in embeddings model, 213 MB, once
pnpm app:mock   # an invented library; nothing leaves this machine
pnpm app        # your own server, from .env.local and secrets/; or the connect screen if none is set
```

JellyMind starts in read-only mode: it changes nothing on the server, and keeps your list and
progress on this device.

The built-in model is EmbeddingGemma. Gemma is provided under and subject to the Gemma Terms of Use
found at gemma.ai/resources/terms.

## Check it

```sh
pnpm server     # one index for every device, read from your server; see docs/PLAN.md 4.7
pnpm check      # types, lint, tests
pnpm e2e        # drives the app against the mock server
pnpm live:app   # drives the app against your server, reading only; prints counts, never titles
```
