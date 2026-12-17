# Round 2 — Daemon media/phone-adb/ssh notes

Scope: daemon media, phone/ADB, SSH/VNC, desktop/remote handlers. Read-only review; findings are candidates.

## Candidate findings

### R2-DM-01 — VNC handshake loses buffered bytes after `unshift()`
- Severity: high
- File: `daemon/src/ssh_vnc_client.js:33-37`
- Trigger: VNC server sends SecurityResult + ServerInit + desktop name in one chunk; `readBytes` unshifts extra bytes then removes data listener; flowing socket can emit buffered tail with no listener.
- Impact: second read times out/connection fails.
- Minimal repair: pause socket before cleanup/unshift and resume on next read, or persistent per-socket byte queue.
- Spot check: confirmed per-call cleanup/unshift pattern.

### R2-DM-02 — VNC password auth fails on OpenSSL 3/Node 26
- Severity: high
- File: `daemon/src/ssh_vnc_client.js:68`
- Trigger: `crypto.createCipheriv("des-ecb", ...)` throws ERR_OSSL_EVP_UNSUPPORTED; any VNC security type 2 auth fails.
- Minimal repair: use available `des-ede3` with 8-byte key repeated three times and no padding, or pure-JS DES.
- Status: agent verified on installed Node v26.8.1.

### R2-DM-03 — Advanced SSH stop hangs with half-open clients and skips session/PTY cleanup
- Severity: medium
- File: `daemon/src/advanced_ssh_server.js:253-259`
- Trigger: client connected but never ready; stop awaits server.close() indefinitely and leaves active sessions/PTYs not ended via endSession.
- Minimal repair: track all accepted clients, end sessions/PTYs, close/destroy clients or closeAllConnections, bounded close.

### R2-DM-04 — Viewer disconnect during desktop_start await leaves orphan encoder
- Severity: medium
- File: `daemon/src/handlers/remote.js:176-189`
- Trigger: socket closes while desktop_start awaits monitors/monitorAt before video.start(); close cleanup sees video stopped, continuation starts encoder with no watchers.
- Minimal repair: recheck watcher/socket after each await and before/after start; stop if gone.

### R2-DM-05 — Source forwarding misses view-only state for clipboard_get
- Severity: medium
- Files: `daemon/src/handlers/sources.js:48,92,112-116`, `daemon/src/handlers/computers.js:33`
- Trigger: local paused control, start pc: source; source start sets local `_viewOnly` but forwards original msg; raw remote daemon receives clipboard_get as non-view-only; routed gate regex excludes clipboard_get.
- Minimal repair: include clipboard_get in routed view-only gate and forward computed viewOnly/forced state in source desktop_start.

### R2-DM-06 — Socket close during adb() startup leaves orphan scrcpy session
- Severity: medium
- File: `daemon/src/handlers/phone_adb.js:374,395-396`
- Trigger: first phone open awaits ensureTools inside adb(); socket closes then continuation creates/starts Session for closed socket.
- Minimal repair: after await check view still registered/socket ready before creating or starting session.

### R2-DM-07 — adb_type/adb_gamepad register socket cleanup after control await
- Severity: medium
- Files: `daemon/src/handlers/phone_adb.js:843-846,858-859,272-288`
- Trigger: control() starts downloading session; socket disconnects during await; `hookSocket(ws)` runs after close event, so cleanup never releases held keys/UHID pads.
- Minimal repair: hook socket before await, recheck socket ready, track held keys per session.

### R2-DM-08 — KVM apply drops changes made while in flight
- Severity: medium
- File: `daemon/src/handlers/kvm.js:290-296`
- Trigger: apply in flight awaits computers.link; kvm_set updates config and apply returns existing promise; new config not applied until later event.
- Minimal repair: dirty/pending flag loops doApply after current completes.

### R2-DM-09 — KVM failed helper spawn leaves stale helper and unguarded output handlers
- Severity: medium
- File: `daemon/src/handlers/kvm.js:332-359`
- Trigger: spawn emits error; st.helper remains failed truthy object so never respawns; stdout/stderr handlers lack identity checks after disable/replace.
- Minimal repair: clear st.helper on error (if same proc), guard handlers by proc identity, kill old helper on replace/disable.

### R2-DM-10 — Power assertion lifecycle gaps
- Severity: medium
- File: `daemon/src/power_manager.js:106-110,158-161`
- Trigger: Linux systemd-inhibit exits unexpectedly: child cleared but `inhibited` stays true so never restart. Windows old helper error after new start nulls new helper; no exit respawn.
- Minimal repair: clear inhibited on Linux exit; identity-guard Windows error/exit handlers and mirror Linux respawn behavior.

### R2-DM-11 — Bastion proxy target survives early client disconnect / unguarded writes
- Severity: medium
- File: `daemon/src/ssh_bastion.js:331-359`
- Trigger: stream closes before target ready; target stays connected/connecting and open callback still runs; stderr/write callbacks can throw on closed stream.
- Minimal repair: attach stream close/error before connect to end target and flag closed; abort ready/open if closed; wrap stream writes.

### R2-DM-12 — desktop_capture/check reachable by view-only viewer
- Severity: medium
- File: `daemon/src/handlers/remote.js:545-550` (capture helper at `desktop/capture.js:3529`)
- Trigger: view-only socket invokes desktop_capture_check/desktop_capture for protected hwnd; handlers lack canControl check; check actively gates/ungates and returns pixel stats.
- Minimal repair: require canControl (or explicit capture permission) for both.

## Checked with no additional findings
First-round DM-12/14/15/17/18/23/24/25-28/32/34-40/48/50 fixes hold; rechecked scrcpy parser/framing, adbmdns bounds, tools lifecycle, phone.js relay/view-only/pause, phone_sync clipboard/settings, webcam/hotkeys/pc_media/toast/pc_notifs identities, desktop audio/video/input/HID, computers welcome timeout/close/pinning, KVM receive guards. DM-30/52/53/DC-18 remain untouched.
