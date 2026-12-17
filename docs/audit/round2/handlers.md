# Round 2 — Daemon handlers/HTTP/CLI notes

Scope: `daemon/src/handlers/*`, `http/*`, `cli.js`, `server.js` wiring, doctor/diagnostic/plugins. Read-only review; findings are candidates.

## Candidate findings

### R2-DH-01 — `phone_req` bypasses phone-control policy and view-only
- Severity: high
- Files: `handlers/phone.js:273-297`, `policy.js:206-208`
- Trigger: authenticated/view-only socket sends `phone_req` (sms send, calls dial, toggles, notif actions) while `AllowPhoneControl=0` or viewOnly; handler has no canControl check and policy sets omit `phone_req`.
- Minimal repair: add `phone_req` to `PHONE_EXTRA`/policy; gate mutating svc/op branches with canControl/viewOnly.

### R2-DH-02 — View-only not enforced for phone storage and ADB phone control
- Severity: high
- Files: `handlers/phone.js:247-259`, `handlers/phone_adb.js:808-822,841-881,1055-1148,1193-1249,1251-1302`
- Trigger: view-only socket calls `phone_fs` write/mkdir/delete/rename; `adb_fs` delete/write/rename, `adb_push`, `adb_action`, `adb_clipboard_*`, `adb_open` then `adb_input/type/gamepad` or own feed view; none check `ws._viewOnly`.
- Minimal repair: centralize control check (`controlAllowed && !_viewOnly && !_viewOnlyForced`) on mutating/input/clipboard branches; keep list/read allowed.

### R2-DH-03 — `phone_clip`/`phone_copied` bypass `AllowClipboard`
- Severity: high
- Files: `handlers/phone_sync.js:198-262`, `policy.js:209`
- Trigger: `AllowClipboard=0`; phone sends `phone_sync_set {clipSync:true}` (ungated), `phone_clip` text/png (png also when paste:true), `phone_copied` files; handlers call clipboard set directly and policy misses these types; no view-only gate.
- Minimal repair: add `phone_clip`/`phone_copied` to CLIPBOARD, gate clipboard-set branches on controlAllowed/viewOnly; gate phone_sync_set.

### R2-DH-04 — clippy capture text leaks to view-only/paused clients
- Severity: high/medium
- Files: `handlers/remote.js:595-598`, `server.js:793-802,159-160` (compare `server.js:900-910`)
- Trigger: clippy capture calls `broadcast({type:"clippy_copy", text...})` to all authed clients with no view-only/pause filter; `clippy_latest` has no canControl check and is pause-allowed.
- Minimal repair: skip view-only/non-viewers or require canControl on clippy_copy broadcast; require canControl for clippy_latest and consider removing from PAUSE_ALLOWED.

### R2-DH-05 — Screen capture allowed while `AllowRemoteControl=0`
- Severity: medium
- Files: `policy.js:195-204`, `handlers/remote.js:337-350,545-550`
- Trigger: policy AllowRemoteControl=0 blocks start/key but `desktop_frame` still returns JPEG (and is pause-allowed), `desktop_capture`/`desktop_capture_check` run helper checks/changes without policy or canControl.
- Minimal repair: add desktop_frame/capture/capture_check to REMOTE_CONTROL or policy checks; gate capture_check on canControl.

### R2-DH-06 — Hook-trust bypass via `propose`; approvals ignore view-only
- Severity: medium
- Files: `handlers/system.js:50-67`, `tool_approval.js:15,52-54,67-73`, `proposals.js:51-72`
- Trigger: client sends propose with detail `{hook:true, agentSession:"X"}` then approve all:true; system trusts X for 24h. Propose/approve/reject lack view-only gate.
- Minimal repair: server-side private set of hook proposal ids; trust only those; reject propose/approve from view-only sockets.
- Overlap: R2-DC-03.

### R2-DH-07 — Remaining control/state handlers ignore `ws._viewOnly`
- Severity: medium
- Files: `handlers/pc_pad.js:54-77`, `handlers/display.js:17-50`, `handlers/remote.js:537-539,545-550`, `handlers/kvm.js:426-450`, `handlers/computers.js:293-298`
- Trigger: view-only socket sends `pc_gamepad`, `display_extend`/off, `desktop_quality` (shared quality; pause-allowed), `kvm_set`, `pc_send` relayed control messages, desktop_capture*; no view-only check; display_extend also lacks policy set.
- Minimal repair: reject view-only on all; move desktop_quality behind canControl/not pause-allowed; consider REMOTE_CONTROL for display_extend/off.

### R2-DH-08 — KVM held keys/buttons stuck when control paused mid-session
- Severity: medium
- Files: `handlers/kvm.js:413-420,452-461,488-493,554-581`
- Trigger: key/button held (`recv.held`), owner pauses control; kvm_in returns early for every message including `"leave"`/key up/button up; release never runs; recv ownership/position stale; no access control-change hook.
- Minimal repair: on refusal/control change release held state, clear pos/owner, send kvm_back/refused; at minimum let leave/up through or hook control change.

### R2-DH-09 — `pocketdesk stop` force-kills unrelated listeners and sends token to unverified CLI port
- Severity: medium
- File: `cli.js:123-150,22-30`
- Trigger: daemon not running; unrelated listener on CLI/page/daemon port; stop loops all PIDs whose start time <= creation time and taskkill /T /F; if daemonPort answers, POSTs /shutdown with master bearer to unverified CLI port.
- Minimal repair: early return if `was` false unless verified PocketDesk process; verify CLI /status shape before sending token; restrict kill sweep to expected command line/profile.

### R2-DH-10 — Doctor agent checks unreachable in normal installs; bundle logs wrong dir/names
- Severity: medium/low
- Files: `doctor.js:92-104`, `cli.js:258-261`, `handlers/system.js:175-178`, `diagnostic.js:73-96` vs `logbook.js:65-68`
- Trigger: diagnose only scans `[manifests, RH_MANIFESTS]`; callers pass none; builtin/user manifest dirs never added. `logTail` defaults to `configDir/daemon.log(.1)` while logger writes `logs/daemon-YYYY-MM-DD.log`.
- Minimal repair: default manifests from registry/loadManifests; point logTail at logbook logDir/dailyFile names.

### R2-DH-11 — DC-09 profile relocation incomplete (duplicate confirmation)
- Severity: low/medium
- Files: `chat.js:22-23,44`, `scheduler.js:9-10`, `session-store.js:6-7`, `doctor.js:17,49`, `freebuff_control.js:232`
- Overlap: R2-DC-10/R2-CC-04.

### R2-DH-12 — Session hook fired twice; logger peer address never populated
- Severity: low
- Files: `handlers/agents.js:200-203`, `sessions.js:145-147`, `server.js:1251-1254`, `plugins/logger-plugin.js:31-47`, `server.js:497-519`
- Trigger: sessions.create emits create -> server onSessionCreated; agents.create also calls hook explicitly -> duplicate count/full-session arg shape. logger reads `ws._remote` but server never assigns it.
- Minimal repair: remove one dispatch, standardize payload; set `ws._remote = clientIp` (or transport label). Also note registry.loadManifests does not validate drop-in manifests.

## Minor observations
- `handlers/phone_adb.js:585` `feedInput` uses `Number.isFinite(Number(m.fx))`, coercing null/"" to 0.
- `sources.js:111-116` returns `desktop_input_ok` when refusing clipboard_set/desktop_nav (client expects clipboard_set_ok).
- `config.js:116-139` saveConfig persists env-derived port/iroh/relay fields on later config saves.

## Checked with no new findings
HTTP routes/static/transport guards, localSettings/body cap, requestHandler catch, WS auth/pipelining/hello cap/timing-safe compares/stale version, cli-server host/bearer/body/approval/term regex, CLI detach quoting/pageUrl/record, prior handler fixes for attachments/chatmsg/permission/git/worktree/agent_panel/ssh secrets/kvm/computer welcome/sources/shareFeed/adb_fs/pc_pad/phone request-origin.
