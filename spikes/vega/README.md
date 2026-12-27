# Vega test app

Answers one question: can a Fire TV app on Vega OS reach a server on the home network and play
its videos? Results are in [docs/PLAN.md](../../docs/PLAN.md), under Fire TV. It only talks to the
mock Jellyfin and to made-up clips. It is not the real app and is not part of the pnpm workspace.

```sh
source ~/vega/env
vega virtual-device start
node spikes/vega/host.ts                       # leave running; prints what the app reports
cd spikes/vega && npm install
npx react-native build-vega --build-type Release
vega run-app build/aarch64-release/jellymindspike_aarch64.vpkg com.jellymind.spike.main -d VirtualDevice
```

On a real stick: start `host.ts --network`, put the computer's address in `src/host.ts` and in
`allowed-domains` in `manifest.toml` (do not commit it), and use the armv7 package.
