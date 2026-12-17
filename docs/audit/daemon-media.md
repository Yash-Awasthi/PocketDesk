# Daemon media/desktop/phone-adb/ssh audit

Scope: media, desktop, phone-adb, ssh modules in `daemon/src`. IDs are stable for review. None of these items are fixed yet except DM-13 (same as DS-08).

## Crashes / DoS / resource leaks

- **DM-01 - adbmdns parse malformed/truncated records can crash daemon - `open`** - `phone_adb/adbmdns.js:64-93`; validate record bounds throughout parse, wrap whole parse in try/catch.
- **DM-02 - tools download response error unhandled/leak - `open`** - `phone_adb/tools.js:64-84`; use `stream.pipeline`, destroy/cleanup `.part` on error.
- **DM-03 - HID device destroyed on successful connect - `open`** - `desktop/input_hid.js:355-368`; `done()` destroys socket on resolve; only destroy on timeout/error.
- **DM-04 - Stale PsHelper close wipes new helper waiters - `open`** - `desktop/capture.js:1852-1859`; capture old proc identity and ignore stale close.
- **DM-05 - PsHelper spawn/stdin missing error listeners - `open`** - `desktop/capture.js:1815,1823-1859,1900`; attach error handlers.
- **DM-06 - PsHelper concurrent ensure returns before ready - `open`** - `desktop/capture.js:1810-1811`; check `starting` before `proc` reuse.
- **DM-07 - Spawned media helpers lack error listeners - `open`** - `desktop/capture.js:1552`, `webcam.js:52`, `desktop_audio.js:160`, `hotkeys.js:52`, `pc_media.js:37`, `toast.js:37`; add error handlers/cleanup.
- **DM-08 - Linux systemd-inhibit child leaks on stop - `open`** - `power_manager.js:79-116`; store child and kill on stop/exit.
- **DM-09 - macOS/Windows assertion spawn lacks error handlers - `open`** - `power_manager.js:54-62,129-141,173-180`; add handlers and no-op unknown platform.
- **DM-10 - pc_notifs watch async race - `open`** - `pc_notifs.js:61-89`; generation token/recheck after awaits.
- **DM-11 - scrcpy start post-prepare failure leaks forward/process - `open`** - `phone_adb/scrcpy.js:127-152`; attach proc error and close in catch.
- **DM-12 - scrcpy reader hangs if socket closes between reads - `open`** - `phone_adb/scrcpy.js:198-222`; keep closed flag and reject immediately.
- **DM-13 - recorder screen stdin EPIPE unhandled - `fixed*`** - `recorder.js:207-213`; stdin error listener added (same as DS-08).
- **DM-14 - ssh_bastion proxy setup throws from callbacks - `open`** - `ssh_bastion.js:294-345`; wrap readFile/connect and return channel error/exit.
- **DM-15 - ssh_bastion stop ignores inbound clients - `open`** - `ssh_bastion.js:220-227`; track/end inbound clients or closeAllConnections.
- **DM-16 - ensureTools minor race - `open`** - `phone_adb/tools.js:105-135`; clear fetching before settle/microtask guard (low).
- **DM-17 - desktop_audio stale exit stops new stream - `open`** - `desktop_audio.js:169,207-209`; guard exit/error with proc identity/generation.

## Functional bugs / races

- **DM-18 - HID modifiers latch / VK modifiers mapped to 6-key array - `open`** - `desktop/input_hid.js:479-495,183-187`; separate held modifier tracking into byte 0 and clear on up/clear.
- **DM-19 - webcam stale decoder/session race - `open`** - `webcam.js:64-80,92-155`; guard `ff === this.ff`, `session === this.session`, per-decoder `fed`, remove listeners.
- **DM-20 - webcam stop leaks vcam process - `open`** - `webcam.js:158-174`; kill helper after stdin end/timeout.
- **DM-21 - xdotool text option injection - `open`** - `linux_desktop.js:165-168`; pass `--` before text.
- **DM-22 - input error detail dropped - `open`** - `desktop/input.js:53`; pass `r.detail` to `inputError`.
- **DM-23 - pulse monitor fallback uses default source/mic - `open`** - `desktop_audio.js:7-15,156-157`; fallback `@DEFAULT_MONITOR@` or fail.
- **DM-24 - desktop_audio stderr stops being drained - `open`** - `desktop_audio.js:175`; keep drain/resume after header.
- **DM-25 - advanced_ssh forceCommand bypassed by shell - `open`** - `advanced_ssh_server.js:320-350`; reject shell or execute forced command when allowedCommands empty.
- **DM-26 - advanced_ssh idle end does not close client/pty - `open`** - `advanced_ssh_server.js:205-217`; close connection and kill pty on idle end.
- **DM-27 - advanced_ssh exec survives disconnect - `open`** - `advanced_ssh_server.js:299-319`; hook stream close to kill proc and guard writes.
- **DM-28 - phone_dav traversal via encoded slash/backslash and MOVE - `open`** - `phone_dav.js:75-83,210-218`; reject `.`/`..`/slashes/backslash in segments and validate destination identically.
- **DM-29 - stale lastFrame after stream stop - `open`** - `desktop/capture.js:2884-2916,2984-2987,3562-3577`; clear lastFrame on stop/last viewer.
- **DM-30 - dispose kills helper before overlay/gate off acks - `open`** - `desktop/capture.js:2769-2773,3562-3577`; await off acknowledgement with timeout.
- **DM-31 - protected sweep continues after redMode off - `open`** - `desktop/capture.js:3107-3172`; re-check redMode after awaits.
- **DM-32 - desktop_video permanently marks transient encoders failed, no startup timeout - `open`** - `desktop_video.js:456-484`; retry transient failures, timeout hung startup.
- **DM-33 - adbqr onPaired fires after cancel - `open`** - `phone_adb/adbqr.js:23-41`; check stopped after awaits before calling onPaired.
- **DM-34 - scrcpy list jar shared concurrently - `open`** - `phone_adb/scrcpy.js:490-510`; unique tag per list invocation.
- **DM-35 - ssh_vnc duplicate disconnect events - `open`** - `ssh_vnc_client.js:215-221,342-359`; emit once/check session map in close.
- **DM-36 - ssh_vnc stale error listeners/unhandled post-connect errors - `open`** - `ssh_vnc_client.js:168-190,294-351`; remove reject once connected and attach persistent handlers.
- **DM-37 - ssh_vnc host keys never persisted (TOFU defeated) - `open`** - `ssh_vnc_client.js:438-464,85-100`; persist/load hostKeys atomically.
- **DM-38 - ssh_vnc SFTP failure leaks SSH session - `open`** - `ssh_vnc_client.js:365-384`; disconnect SSH on sftp failure and cleanup SFTP on SSH close.
- **DM-39 - ssh_vnc importKey can store/return private key as public - `open`** - `ssh_vnc_client.js:502-517`; reject private keys, store formatted public key.
- **DM-40 - ssh_vnc updateProfile unvalidated fields - `open`** - `ssh_vnc_client.js:125-130`; whitelist/type-check updates, preserve id.
- **DM-41 - pc_notifs malformed numeric entity crashes parse - `open`** - `pc_notifs.js:24-40`; validate code point, catch per row.
- **DM-42 - toast echo suppression key mismatch/truncation collision - `open`** - `toast.js:28-33,49-61`; shared normalized key helper with separator.
- **DM-43 - clippy elevated install path unquoted - `open`** - `clippy.js:196-207`, `native.js:23-25`; quote args safely.
- **DM-44 - clippy marks capture seen before successful parse - `open`** - `clippy.js:271-281`; update lastCapture after parse success.
- **DM-45 - diagnostic bundle redacts policy.password boolean - `open`** - `diagnostic.js:48-71,130-142`; preserve policy booleans while redacting secrets.
- **DM-46 - approve-hook fetch no timeout - `open`** - `approve-hook.js:11-28`; add AbortSignal timeout.
- **DM-47 - agent_panel secret masking misses common headers/tokens - `open`** - `agent_panel.js:144-185`; extend key/pattern masking (authorization, cookie, bearer, access key).
- **DM-48 - advanced_ssh authenticate accepts credential-less users - `open`** - `advanced_ssh_server.js:102-121`; return false when neither password nor key configured.
- **DM-49 - watchClipboard(false) default holder cannot clear phone holder - `open`** - `desktop/input.js:171-198`, `desktop/capture.js:3567`; all-holder stop in dispose/clear timer.
- **DM-50 - ssh_bastion unlimited channels/overwritten client tracking - `open`** - `ssh_bastion.js:271-281`; track set of targets and channel limit.
- **DM-51 - pc_media helper exit never restarts watcher - `open`** - `pc_media.js:34-74`; restart/emit state when users > 0.
- **DM-52 - coverChoice stale previous handle/hole - `open` (verify)** - `desktop/capture.js:3581-3612,3643-3649`; validate intended behavior.
- **DM-53 - RedMode background sweep load - `open` (verify)** - `desktop/capture.js:3166-3177`; confirm intended always-on sweep vs viewer gating/backoff.
