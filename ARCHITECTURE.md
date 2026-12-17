# ARCHITECTURE.md

For an agent that has to understand or rebuild PocketDesk. Read `README.md` for features and the
protocol list, `install.md` to install. Version 0.11.2 (`VERSION`), license GPL-3.0-or-later.

## What it is

A phone controls a PC. Three parts:

- `daemon/`: Node.js (>= 26, ES modules) server on the PC. Owns terminals, agent chats, remote
  desktop, phone mirroring, files, SSH, policy.
- `app/`: Android app (Kotlin, Compose; `com.yasha.pocketdesk`, minSdk 30, targetSdk 37). The client.
- `native/`: Rust workspace of Windows helpers: `vcam` (virtual camera DLL), `vcam-host`
  (camera host and registration), `pad` (virtual Xbox 360 controllers through ViGEmBus).

Also: `install.ps1`, `install.sh`, `uninstall.*`, `pocketdesk.*` (installers and wrappers),
`daemon/public/` (browser UI served by the daemon), `daemon/clippy/` (keystroke recorder, C#).

## Runtime layout

```
Android app  <-- WebSocket JSON (wss, port 8765) --> daemon (node daemon/src/index.js)
             <-- iroh QUIC (by public key, any network)
             <-- USB loopback (adb reverse)
daemon --> node-pty terminals --> agent CLIs (claude, codex, gemini, opencode, ...)
daemon --> agent CLIs in stream-json mode (chat) --> parsed to chat events
daemon --> ffmpeg + PowerShell/Swift/X11 helpers --> desktop video, audio, input
daemon --> adb + scrcpy server --> phone mirroring and control
daemon --> native/ helpers --> webcam, gamepads (Windows)
```

Ports (base `port`, default 8765): `port` WebSocket and HTTPS pages, `port + 10` loopback HTTP page,
`port + 20` phone WebDAV (`RH_DAV_PORT`), `4679` CLI loopback (`RH_CLI_PORT`), `8766` optional SYSTEM
console daemon (lock screen and UAC).

State: `RH_HOME` or `~/.pocketdesk`. Holds `config.json` (port, token, tls, iroh), `tls/`, SSH keys,
recordings, helper scripts, `daemon.log` and `daemon.pid` (Unix). `RH_PORT` plus `RH_TOKEN` is the
env-driven launch used by tests: no TLS, no iroh.

## Daemon (`daemon/src`)

Entry: `index.js` sends `list new attach send read resize kill pair record stop status doctor policy
manifests agent redmode version` to `cli.js` (talks to the running daemon on 4679 through
`cli-server.js`); anything else loads `daemon.js`, which loads config, calls `server.start`, and
handles shutdown.

`server.js` is the hub:

- HTTP via `http/transport.js` (TLS only when cert and key both exist), `http/routes.js`
  (`/health`, `/pair`, `/access/*`, settings), `http/static.js` (serves `daemon/public`).
- WebSocket server at `/ws`. Order per socket: first message must be `hello`; messages are queued per
  socket so a pipelined message cannot pass authentication; `plugins` `onMessage` hook may block or
  rewrite; then `handle()` dispatches by `msg.type`.
- `handlers` is one object built from `handlers/*.js` factories, each `(ctx) => ({ type: async (ws, msg) })`:
  `agents`, `files`, `remote`, `system`, `phone`, `phone_adb`, `phone_sync`, `pc_pad`, `display`,
  `computers`, `kvm`, `ssh`, wrapped by `sources.js` (lets a message target a linked remote PC).
  Add a message by adding a key here; additive messages need no protocol bump.
- `refusalFor(type)` (policy) runs before any handler.

Core modules:

| Area | Files |
|---|---|
| Auth and access | `access.js` (password, control gate), `devices.js` (paired devices, tokens, revoke), `totp.js`, `pairing_budget.js` (rate limit), `accounts.js`, `tls-gen.js` |
| Policy | `policy.js`: machine owner's kill switch, keys `AllowRemoteControl AllowWebcam AllowPhoneControl AllowClipboard`; Windows registry `HKLM\SOFTWARE\PocketDesk\Policy` (`RH_POLICY_REG` overrides) plus a JSON store in ProgramData; `policy_cli.js` |
| Transports | `iroh_link.js` (QUIC by key; handshake `CAPS`: `audio_stream`, `input_datagram`), WebSocket in `server.js`, USB via adb |
| Terminals | `sessions.js` (node-pty), `vt.js`, `session-store.js`, `recorder.js`, `worktree.js` |
| Agent chat | `chat.js`, `stream_json_parser.js`, `stream_versions.js`, `registry.js` + `manifests/*.json`, `proposals.js`, `tool_approval.js`, `approval_guard.js`, `approve-hook.js`, `prompt_queue.js`, `scheduler.js`, `agent_*`, `mentions.js`, `slash-commands.js`, `plan_mode.js`, `stats_usage.js` |
| Remote desktop | `desktop_capture.js`, `desktop/capture.js` (Windows/macOS helper layer), `desktop/input*.js`, `desktop/encode.js`, `desktop_video.js`, `desktop_audio.js`, `wayland_desktop.js`, `linux_desktop.js`, `clippy.js`, `watermark.js`, `monitor_names.js` |
| Phone | `phone_adb/*` (adb, mDNS, QR pairing, scrcpy session), `handlers/phone_adb.js`, `phone_dav.js`, `webcam.js` |
| PC extras | `pc_media.js`, `pc_notifs.js`, `pc_power.js`, `power_manager.js`, `wake.js`, `toast.js`, `hotkeys.js` |
| SSH | `ssh_bastion.js`, `ssh_vnc_client.js`, `advanced_ssh_server.js`, `handlers/ssh.js` (loaded on first use) |
| Ops | `config.js`, `status.js`, `doctor.js`, `diagnostic.js`, `eventlog.js`, `logbook.js`, `timeline.js`, `last_error.js`, `atomic_write.js` |
| Plugins | `plugins.js`; hooks `onConnect onDisconnect onMessage onRefused onChatCreated onChatMessage onResult onProposal onProposalApproved onProposalRejected onSessionCreated onSessionExit`; built-ins in `plugins/` |

Manifests (`daemon/manifests/<id>.json`): `id`, `name`, `adapter` (`terminal` or desktop IDE),
`bin`, `install` (npm package), `auth` commands, and a `chat` block (`args`, `format`, `resumeArgs`,
`models`). To support a new agent, add a manifest; a `transcripts` golden in `docs/transcripts/<id>/`
is checked by `test/transcripts.test.mjs`.

### Remote desktop and RedMode

Capture and input run through helper processes: PowerShell/C# on Windows, Swift on macOS, X11 or
Wayland tools on Linux; ffmpeg encodes (path from `FFMPEG_PATH`, set from the installer's copy).
A non-elevated daemon can only see and drive unelevated windows; the elevated install runs as a
Scheduled Task at highest level, and the optional `-Console` install runs a SYSTEM daemon on 8766.
RedMode (`desktop.redMode`, always set true at startup) clears the capture-exclusion flag of protected
windows and gates them so they are not see-through in the mirror; a background sweep
(`watchProtected`) runs for the daemon's life when policy allows remote control, and is parked and
re-armed by the PC owner's remote-access switch (`access.onRemoteChange`).
Do not change capture methodology without the owner's approval.

### Control gate

`access.controlAllowed` is the PC owner's pause. A session can also be view-only (`desktop_start`
`viewOnly`). Input handlers use `canControl(ws)`: controls allowed, not view-only. Full-control
sessions are never restricted.

### Auth model

One master token in `config.json` (the pairing link carries it). A pairing hello that succeeds
through the console rotates the master token and issues the phone its own device token
(`devices.js`). Sockets are stamped with the credential version they proved; after rotation or
revoke a stale socket receives nothing (`stale()` in `server.js` guards `send`, `broadcast`, video
and audio) and is closed on its next message. Protocol version mismatch closes with 4026. Optional
connection password and TOTP ride on `hello`.

## Android app (`app/app/src/main/java/com/yasha/pocketdesk`)

- Connection: `WsClient.kt` (one WebSocket JSON client; routes in order: LAN `wss`, iroh through
  `IrohLink.kt`, USB loopback; reconnect with `ReconnectPolicy.kt` and `since` sequence resume;
  chunked file transfers, PC speaker, desktop/video callbacks). `Protocol.kt` builds and parses
  messages (`Proto.PROTOCOL_VERSION`). `Pairing.kt` parses `pocketdesk://pair#<base64url JSON>`.
  `Tls.kt` pins the leaf fingerprint. `Vault.kt` seals tokens and the iroh key with the Android
  Keystore. `ServerBook.kt` stores saved PCs. `LinkService.kt` keeps the link alive in background.
- Phone as host: `PhoneShare.kt` + `ShareService.kt` (MediaProjection to H.264), `ControlService.kt`
  (accessibility: taps, swipes, keys), `PhoneStorage.kt`, `PcFilesProvider.kt` (PC files appear as a
  storage provider), `RootPanes.kt` (optional root shell), `Peer.kt` (phone-to-phone over LAN/iroh).
- `hub/`: device and grant model for the phone's own hub page.
- `ui/`: Compose screens: Connect, Sessions, Terminal (xterm in `assets/terminal.html`), Chat, Agent,
  Desktop (touch gestures, keyboard, video via `H264Player`/`AacPlayer`), Remote, Deck, Gamepad, Files,
  Ssh, Tools, Peer, Freebuff.

## Native (`native/`)

Rust 2024, workspace crates `vcam`, `vcam-host`, `pad`. Windows only at runtime. The daemon finds
the binaries through `daemon/src/native.js` (`<install>/native`, or `native/target/release` in a
checkout). `vcam-host --register` (admin) copies the DLL to `%ProgramData%\PocketDesk\vcam`, locks
that folder to Administrators and SYSTEM (Users read and execute), and writes the COM and Frame Server
registration under HKLM. Frames arrive on stdin as `PDVF` + width + height + BGRX bytes.
`pad` reads one controller state per stdin line and prints `ready` once ViGEmBus answers.

## Install and run

See `install.md`. Windows: `install.ps1` (elevated copy to `%LOCALAPPDATA%\PocketDesk\app`, Scheduled
Task `PocketDesk`; `-Console` adds the SYSTEM task, copied and ACL-locked under ProgramData by
`daemon/scripts/install-service.ps1`). Unix: `install.sh` to `~/.pocketdesk/app` (or `--dir`),
LaunchAgent or systemd user unit, CLI at `bin/pocketdesk`. `RH_HOME` is the one home variable;
`POCKETDESK_DIR`, `POCKETDESK_HOME` and `POCKETDESK_DAEMON_DIR` are accepted as fallbacks.

## Build, test, check

- Daemon (from `daemon/`): `npm ci`, `npm start`; `npm test` (node:test, concurrency 2, about 6 min);
  `npm run check` (eslint, prettier, UI tokens); `npm run typecheck`; `npm run test:e2e` (Playwright).
  Contracts: `test/protocol-contract.test.mjs` compares messages to `daemon/protocol/compat.json`;
  `daemon/protocol-untested.txt` lists intentionally untested types.
- Android (from `app/`): `./gradlew :app:assembleDebug :app:testDebugUnitTest`.
- Native (from `native/`): `cargo build --release`, `cargo test --release` (GPU tests are ignored).
- Release: `daemon/scripts/release.mjs`; CI in `.github/workflows`.
- Compatibility rule: adding a message is additive; removing, renaming or changing one needs a new
  protocol version (`daemon/src/version.js`) and an entry in `compat.json`.

## Conventions

- Persisted files are written through `atomic_write.js` (temp file plus rename).
- Secrets never go in logs or the diagnostic bundle.
- Helper scripts live in the private config dir, never a shared temp dir.
- Elevation and capture workarounds are deliberate; do not remove them.
