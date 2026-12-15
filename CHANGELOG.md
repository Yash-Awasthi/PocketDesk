# Changelog

Newest first. Each section is headed by the `versionName` in
`app/app/build.gradle.kts`, and `versionCode` only ever moves forward;
`daemon/test/android-ci.unit.test.mjs` enforces both, so a release that forgets
an entry or reuses a build number fails the suite.

Tags before 0.11.0 predate this file.

## 0.11.2

### Corrective
- MediaTek phones no longer reboot during a desktop session: AV1 is no longer
  offered to the PC there, because their video co-processor hung on a live AV1
  stream and the kernel panicked (seen on MT6989).
- iroh video streams are freed as each one ends, so a long session off the
  PC's Wi-Fi no longer piles up native memory.
- Messages from the PC are applied on the main thread, startup survives a
  failing Keystore, native library or system service, and a Keystore failure no
  longer wipes the saved PCs.
- A desktop view that rebuilds stops its old decoder, and a decoder error
  recovers instead of freezing the picture.
- The default logon task restarts only a failed run; an explicit stop ends the
  task successfully, so it stays down.

### Added
- The desktop view shows the stream's resolution, codec and the app's memory.
- The daemon answers its first tool scan from the last run's cache.
- `RH_GOP_FRAMES` and `app/scripts/soak.ps1` for a quick memory soak.

## 0.11.0

### Corrective
- The default install is unelevated and stays stopped: a per-user task at
  `RunLevel Limited` with no restart policy, and `-Protected` is the explicit
  opt-in for an elevated daemon.
- No tray, no icon, no logon notice: the daemon starts at logon and its local settings page is
  the only entry point; `pocketdesk stop` also kills the
  PowerShell, ffmpeg and helper children; `pocketdesk --status` prints
  elevation, auto-start, restart policy, ports and the data folder.
- Start, stop and policy events go to the Windows Event Log under `PocketDesk`.
- Android builds on stable releases (AGP 9.5.2, Kotlin 2.4.21, Compose BOM
  2026.11.01); the daemon is on node-pty 1.1.0.

### Added
- Instrumented Android tests for pairing, TLS pinning, the five main screens,
  LinkService and AppLock, with an emulator CI job for API 30 and 37.
- Token rotation on pairing and on revoke: a superseded token closes 4003 on
  its next message.
- `docs/RUNBOOK.md`, the ADR set, and the CONTRIBUTING pre-push gate.

### Changed
- No `exec` with interpolated strings and no `shell: true` outside `scripts/`;
  both are guard tests in the daemon suite.
- README, `CONTEXT.md` and the feature matrix describe the tree that exists,
  and the daemon protocol table is generated from the handler registry.
