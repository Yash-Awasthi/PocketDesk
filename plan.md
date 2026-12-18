# PocketDesk next plan — cross-platform ambitions

Status: planning only. Clippy follow-ups are implemented and verified (`541299f`); nothing below is
started yet except the existing cross-platform foundations listed under "Already in place".

## Direction

PocketDesk stays local-first and self-hosted: no cloud, no accounts, direct LAN/iroh pairing.
The goal is two-way connectivity between the devices we can actually support:

- phone to PC, PC to phone;
- phone to Mac, Mac to phone;
- phone to Linux, Linux to phone;
- Android to Android (already exists);
- iOS as a client to Windows/macOS/Linux/Android hosts.

"Two-way" must follow OS limits, not marketing promises. Define capability tiers up front:

| Host | Tier | Notes |
|---|---|---|
| Windows | Full | Desktop/input/audio, console SYSTEM endpoint, Clippy, drivers (vcam/pad/virtual display), full elevation behavior |
| macOS | Consent-based full user control | TCC permissions (Screen Recording, Accessibility, Input Monitoring, Microphone, Local Network) via a signed/notarized helper; no UAC/system-console/secure-desktop equivalent |
| Linux | Full on X11; reduced on Wayland | Wayland needs portal/PipeWire capture and portal/polkit/uinput input; compositor-dependent |
| Android | Client + host (existing) | Host uses MediaProjection + Accessibility with explicit user consent; phone-to-phone already exists |
| iOS | Client only | Can view/control another host; cannot be a persistent host or let another device control other apps |

## Already in place

- Android ↔ Android phone-to-phone (`Peer.kt`, `PhoneShare.kt`, `ShareService.kt`, `ControlService.kt`) over LAN/iroh with QR secret; no PC required.
- Windows, macOS and Linux daemons; browser hub and "Computers" routing; Windows/macOS/Linux PC control; phone attach via ADB/app.
- macOS Swift helper with ScreenCaptureKit/VideoToolbox capture, permission prompts, LaunchAgent.
- Linux X11 capture/input and partial Wayland support; systemd user service.
- Clippy bundled with PocketDesk on Windows (persisted toggle, shared task/data folder, auto-paste, uninstall purge).

## Phase 1 — Make macOS a proper host

Priority: highest cross-platform gap. Windows elevation features are not portable; do not fake them.

Deliverables:
- Ship the Mac helper as a stable signed/notarized bundle/app identity so TCC grants survive updates; do
  not rely on loose ad-hoc `node`/scripts that lose permissions on rebuild.
- Permission onboarding and recovery: Screen Recording, Accessibility, Input Monitoring, Microphone,
  Local Network; status checks in Doctor; explain how to grant/revoke/relaunch.
- LaunchAgent for the normal hidden daemon (already exists) plus an optional signed privileged helper /
  LaunchDaemon only where truly privileged work is needed, always with user authorization.
- Verify real workflows on Mac hardware: desktop view/input/clipboard/audio, Retina + multi-monitor,
  terminal/files/chat/agents, phone hub/ADB/scrcpy, screenshots/recording, KVM, power/wake where allowed.
- Explicitly document/omit Windows-only features on macOS: UAC/secure desktop/login-window control,
  SYSTEM console endpoint, RedMode capture-exclusion forcing, vcam, Xbox/ViGEm pad, virtual monitor,
  Windows notifications/registry policy. Optional driver/extension work only as separate signed
  projects (CoreMediaIO Camera Extension, DriverKit, CGVirtualDisplay), not promised as parity.
- Upgrade/install/uninstall must preserve or cleanly reset permissions and helpers.

Acceptance: fresh Mac install prompts for each needed grant; deny→recover flows work; all supported
features pass on real macOS; unsupported Windows-only actions are hidden or clearly marked, not failing
silently.

## Phase 2 — Make Linux a proper host

- Finish X11 parity (capture/input/audio/clipboard, multi-monitor, hotkeys, phone control).
- Wayland: XDG Desktop Portal + PipeWire screen capture with consent, portal/uinput/polkit-based input;
  document per-compositor support (GNOME/KDE/wlroots) and what falls back.
- Installer installs/checks helper dependencies (`ffmpeg`, portal, `xdotool`, `xrandr`, `ydotool`/
  `uinput` rules) and reports missing pieces in Doctor.
- Test on real X11 and Wayland machines; keep terminals/files/agents working even when capture is
  unavailable.

## Phase 3 — iOS client (client-only)

- Swift client for iPhone/iPad: pair/discover, TLS pinning (and iroh if Swift binding/FFI is viable),
  connect to Windows/macOS/Linux/Android hosts.
- View and control desktop, files, chat, terminal, clipboard where iOS allows; reconnect/background
  lifecycle; local network permission UX; App Store privacy/signing constraints.
- Explicitly out of scope: iOS as a persistent host, controlling other iOS apps, background clipboard/
  screen capture. Later optional: user-started ReplayKit broadcast extension to share this iPhone's
  screen temporarily, not remote control of iOS.

## Phase 4 — Android host and any-to-any hub hardening

- Keep the existing Android phone-to-phone/Peer + MediaProjection/Accessibility host path.
- Harden consent UX (screen-capture prompt, Accessibility control enable/disable), reconnect/session
  recovery, audio/clipboard parity, and multi-device routing through the hub.
- Verify the cross-OS matrix on real devices: Android↔Android, phone↔Windows, phone↔macOS,
  phone↔Linux, browser↔each host, and phone↔iPhone (iOS as controlling client only).

## Phase 5 — CI speedups (land first/alongside Phase 1)

- Split the Windows daemon test job into 3 shards on separate `windows-latest` runners using Node 26
  `--test-shard=1/3`, `2/3`, `3/3` (or explicit balanced file groups if needed).
- Keep lint/typecheck/C#/C# Clippy compile + PowerShell parser checks in one shard or a small prep
  job; each shard runs `npm ci` and its tests with `fetch-depth: 0` and unique artifact names.
- Leave macOS/Linux daemon jobs single initially; shard later only if they become the bottleneck.
- Keep real Mac/Linux permission and display checks as hardware verification, not hosted CI gates.

## Explicitly dropped from the roadmap

- WebRTC screen bridge: existing WebSocket + hardware H.264/HEVC/AV1 + iroh already cover LAN/remote
  desktop and browser hub. Only revisit for a concrete browser-only/no-daemon media requirement.
- Provider presets: not a connectivity or PocketDesk core concern; agent manifests/CLI auth handle it.
- Native desktop app: browser hub already covers desktop on all platforms; use effort on hosts/iOS.
- Full iOS remote control/host and Windows elevation/secure-desktop parity on macOS: blocked by OS
  security models; do not promise them.
