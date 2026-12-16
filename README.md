# PocketDesk

Self-hosted bridge for driving AI coding agents, terminals, files, and desktop tools on a PC
from an Android app and a browser hub.

## Architecture

- `daemon/` — plain-ESM Node daemon (Node >= 26). WebSocket + HTTP on port 8765, loopback
  page on port + 10 (8775), phone WebDAV on port + 20 (8785), CLI loopback on 4679.
  Handlers live in `src/handlers/`, PTY sessions in `src/sessions.js` (node-pty), agent CLIs in
  `src/chat.js` + `src/manifests/*.json`, desktop capture/input in `src/desktop/` and
  `src/linux_desktop.js` / `src/wayland_desktop.js`, the web hub in `public/` (plain ES
  modules, no bundler). State defaults to `%USERPROFILE%\.pocketdesk` (`~/.pocketdesk`).
- `app/` — Android app (Kotlin, Jetpack Compose, OkHttp WebSocket). Screens are under
  `app/app/src/main/java/com/yasha/pocketdesk/ui/`; protocol helpers in `Protocol.kt` /
  `WsClient.kt`; connection/TLS/pairing in `ConnectRoute.kt`, `Pairing.kt`, `Tls.kt`, `Vault.kt`.
- `native/` — Rust workspace: `vcam` (virtual camera DLL), `vcam-host` (host exe), `pad`
  (ViGEmBus controller helper).
- Transport: LAN WebSocket over TLS; off-LAN through iroh (`@number0/iroh`) when available.

## How to run

### Daemon

```bash
cd daemon
npm ci
npm start          # ws/http on 8765, loopback page on 8775
```

The banner prints the local URL, WebSocket URL, pairing QR URL and iroh endpoint id; settings
persist to `~/.pocketdesk/config.json`. Env overrides: `RH_HOME`, `RH_PORT`, `RH_TOKEN`,
`RH_CLI_PORT`, `RH_MANIFESTS`, `POCKETDESK_DATA` (throwaway instance), `RH_CONSOLE`,
`RH_LABEL`, `RH_IROH`, `RH_IROH_RELAYS`.

Diagnostics: `node src/cli.js status|stop|pair|list|record|doctor`, `node src/doctor.js`,
`node src/index.js --status`.

### Hub

Served by the daemon at `http://127.0.0.1:8765/` (and the loopback page on 8775).

### Phone app

```bash
cd app
./gradlew assembleDebug --no-daemon    # APK in app/app/build/outputs/apk/debug/
./gradlew lintDebug testDebugUnitTest assembleDebug --no-daemon
```

### Native helpers (Windows)

```bash
cd native
cargo build --release                  # pocketdesk_vcam.dll, pocketdesk-vcam-host.exe, pocketdesk-pad.exe
```

### Tests

```bash
cd daemon
npm test                               # node --test suite
npm run check                          # eslint + prettier + ui tokens
npm run typecheck                      # tsc --checkJs via scripts/typecheck.mjs
npm run test:e2e                       # Playwright hub tests
```

## License

GPL-3.0-or-later. See `LICENSE` and `NOTICE`.
