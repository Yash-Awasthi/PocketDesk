# Round 2 — Cross-cutting/tests/scripts notes

Scope: cross-module contracts, install/scripts, native helpers, tests, transports. Read-only review; findings are candidates.

## Candidate findings

### R2-CC-01 — Android SAF display names can traverse on PC uploads/renames
- Severity: high
- Files: `ui/DesktopTransfer.kt:39,115-116`, `ui/FilesScreen.kt:136-138`, `ui/SessionsScreen.kt:352-354,449-457`, `PcFilesProvider.kt:105-108`, `Protocol.kt:695-698`; daemon `fs_ops.js:73-80,273-295`
- Trigger: DocumentsProvider returns `DISPLAY_NAME` containing `../` (or separators); PC paths are built under Downloads/current folder; daemon confinement only to home/tmp allows overwrite of `~/.pocketdesk/config.json` or sibling home files. `renameDocument` also passes raw name.
- Minimal repair: centralize display-name sanitization (basename, strip `/` `\\`/NUL, reject `.`/`..`) before building remote paths/upload/rename; optionally reject separators in daemon writeFileChunk.
- Overlap: same rename issue noted in R2-AK-08 and R2-AU-07; this expands to uploads from Desktop/Files/Sessions.

### R2-CC-02 — View-only/policy gates bypassed for phone hub/storage/clipboard sync
- Severity: high
- Files: `daemon/src/handlers/phone.js:247-259,273-296`, `phone_sync.js:218-262`, `policy.js:206-217` (compare phone relay viewOnly check at phone.js:155-163)
- Trigger: view-only viewer sends `phone_req` (SMS/call/toggle/find/capture/clipboard set) or `phone_fs` mutations; no `_viewOnly` check. With `AllowPhoneControl=0`, `phone_req` not in policy sets; with `AllowClipboard=0`, `phone_clip`/`phone_copied` call clipboardSet directly.
- Minimal repair: add `phone_req` to PHONE_CONTROL (or gate by svc/op), add viewOnly/controlAllowed checks to phone_req/phone_fs mutations/phone_sync_set; add phone_clip/phone_copied to CLIPBOARD and route downloads through policy gate.
- Overlap: R2-DM-05/source forwarding separate.

### R2-CC-03 — Iroh Node lease leak on close (duplicate confirmation)
- Severity: medium
- File: `IrohLink.kt:53-55,184-190,248-257,316-324`
- Status: cross-checked with R2-AK-01; `close()` never releases lease and `finish()` CAS fails afterwards.

### R2-CC-04 — DC-09 profile-root fix incomplete across modules
- Severity: medium
- Files: `chat.js:22-23,44`, `scheduler.js:9-10`, `session-store.js:6-7`, `freebuff_control.js:230-233`, `doctor.js:17,49`
- Trigger: `RH_HOME`/absolute `POCKETDESK_DATA` relocation still writes chat history/attachments, schedules, sessions, freebuff vault, doctor state under real home; absolute POCKETDESK_DATA mis-joined in freebuff.
- Minimal repair: shared profile-root helper honoring absolute `POCKETDESK_DATA` and `RH_HOME`; add relocation test.
- Overlap: R2-DC-10.

### R2-CC-05 — Windows launcher TLS detection matches iroh enabled flag
- Severity: medium
- File: `daemon/scripts/PocketDeskLauncher.cs:291-301,47,143-156`
- Trigger: `tls.enabled=false` + `iroh.enabled=true`; `json.Contains("\"enabled\": true")` sets tls=true; pairing page TLS probe fails and doesn't open.
- Minimal repair: parse/extract the `tls` object's enabled field specifically.

### R2-CC-06 — Elevated Windows install does not copy native helpers
- Severity: medium
- Files: `install.ps1:110-125`, `daemon/scripts/install-service.ps1:36-50,120-129`, `daemon/src/native.js:10-19`
- Trigger: default elevated install puts helpers in `%LOCALAPPDATA%\PocketDesk\app\native` but protected/console copies omit `native`; daemon cannot find webcam/gamepad helpers.
- Minimal repair: copy native dir into protected/console install roots and add installer static check.

### R2-CC-07 — vcam elevated register uses user-creatable ProgramData directory
- Severity: high
- File: `native/vcam-host/src/win.rs:95-107` (compare `install-service.ps1:106-119`)
- Trigger: unprivileged user pre-creates/junctions `C:\ProgramData\PocketDesk\vcam`; elevated `--register` copies DLL there and registers HKLM InprocServer32; user replaces DLL loaded by apps.
- Minimal repair: mirror service hardening: reject reparse points/non-admin ownership, create with Administrators+SYSTEM ACL, verify source/destination ACLs, clean stale versioned DLLs.

### R2-CC-08 — Unix installer custom `--dir`/env story inconsistent
- Severity: medium
- Files: `install.sh:19-30,95,136,146-147,158-190`, `daemon/scripts/unix/pocketdesk:8-16`, service/plist templates
- Trigger: `--dir /opt/pocketdesk` installs app there but service has no `RH_HOME`, CLI uses `POCKETDESK_HOME`/`~/.pocketdesk`, uninstall uses `POCKETDESK_DIR`; `--dir` with missing value trips set -u.
- Minimal repair: one consistent env var/home across installer/templates/CLI; validate `--dir` argument.

### R2-CC-09 — Android hello omits protocolVersion; protocol_mismatch unhandled
- Severity: medium/low
- Files: `Protocol.kt:217-223`, `WsClient.kt` applyMessage, `daemon/src/server.js:564-578`, `version.js:20`
- Trigger: Android always legacy hello; daemon compatibility check never runs; app ignores mismatch frame and only sees generic 4026.
- Minimal repair: add matching protocol version in Proto.hello, handle protocol_mismatch with upgrade message, add contract test.

### R2-CC-10 — WsClient transfer table collision (duplicate confirmation)
- Severity: medium
- File: `WsClient.kt:916-966,968-1020`
- Status: overlaps R2-AK-07/R2-AU-07; same-path replace or download/upload overlap orphans transfer/stream.

### R2-CC-11 — Test helper REPO path percent-encoded on spaces/non-ASCII
- Severity: low/medium
- File: `daemon/test/helpers.mjs:9`
- Trigger: checkout under path with spaces; `new URL(...).pathname` leaves `%20`; spawn cwd/fs paths broken.
- Minimal repair: `fileURLToPath(import.meta.url)` + `path.resolve`.

### R2-CC-12 — Token persistence skipped with only RH_PORT set (duplicate confirmation)
- Severity: low
- File: `daemon/src/config.js:49-54,112`
- Status: matches R2-DC-09.

## Checked with no new high-confidence findings
- Test global setup env propagation, hardcoded test ports, CLI/routes timing-safe Buffer length checks.
- Android manifest components/permissions/ForegroundService setup/FileProvider paths, TLS fingerprint matching, PhoneStorage guards, FrameIO/iroh frame bounds.
- Protocol contract test current pass; latent gap: handled set omits phone_adb/phone_sync/pc_pad/display/computers/kvm modules.
- shm.rs bounds/security, pad helper handling, transport.js/static.js gating.
