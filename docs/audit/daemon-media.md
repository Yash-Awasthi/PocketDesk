# Daemon media/desktop/phone-adb/ssh audit

Scope: media, desktop, phone-adb, ssh modules in `daemon/src`. IDs are stable for review.
Approved desktop repairs applied to `desktop/capture.js`, `desktop/input.js`, `desktop/input_hid.js`, `desktop_video.js`, and `desktop_audio.js`; DM-30/52/53 and DC-18 remain open pending explicit approval.

## Crashes / DoS / resource leaks

- **DM-01 - adbmdns parse malformed/truncated records can crash daemon - `fixed*`** - Bounds-checked name/record offsets and wrapped parse in catch.
- **DM-02 - tools download response error unhandled/leak - `fixed*`** - Uses `stream/promises.pipeline`; `.part` cleaned on failure.
- **DM-03 - HID device destroyed on successful connect - `fixed*`** - Timeout/error destroy the socket; successful connect keeps it and removes pending handlers.
- **DM-04 - Stale PsHelper close wipes new helper waiters - `fixed*`** - Close/error/stdout handlers guard by current process identity.
- **DM-05 - PsHelper spawn/stdin missing error listeners - `fixed*`** - Spawn, stdin, and stream error paths handled and waiters failed cleanly.
- **DM-06 - PsHelper concurrent ensure returns before ready - `fixed*`** - In-flight `starting` promise is awaited before reusing a helper.
- **DM-07 - Spawned media helpers lack error listeners - `fixed*`** - Added error handlers in webcam/hotkeys/pc_media/toast and approved capture/audio/macOS helper spawns.
- **DM-08 - Linux systemd-inhibit child leaks on stop - `fixed*`** - Child stored and killed on stop/dispose; error/exit clear bookkeeping.
- **DM-09 - macOS/Windows assertion spawn lacks error handlers - `fixed*`** - Added error handlers and no-op unknown-platform assertion.
- **DM-10 - pc_notifs watch async race - `fixed*`** - Generation token checked after open and in interval; `stop()` invalidates watch.
- **DM-11 - scrcpy start post-prepare failure leaks forward/process - `fixed*`** - Start body wrapped; proc error listener and close cleanup on failure.
- **DM-12 - scrcpy reader hangs if socket closes between reads - `fixed*`** - Reader keeps closed flag and rejects immediately.
- **DM-13 - recorder screen stdin EPIPE unhandled - `fixed*`** - stdin error listener added (same as DS-08).
- **DM-14 - ssh_bastion proxy setup throws from callbacks - `fixed*`** - Wrapped key read and connect; reports channel error/exit.
- **DM-15 - ssh_bastion stop ignores inbound clients - `fixed*`** - Tracks inbound clients, ends clients/targets, calls `closeAllConnections`.
- **DM-16 - ensureTools minor race - `fixed*`** - Explicit fetching promise stored/cleared on settle.
- **DM-17 - desktop_audio stale exit stops new stream - `fixed*`** - Loop/ffmpeg exit/error handlers act only while that process is current.

## Functional bugs / races

- **DM-18 - HID modifiers latch / VK modifiers mapped to 6-key array - `fixed*`** - Modifier usages map to report byte 0, held modifiers clear on key-up, and close resets state.
- **DM-19 - webcam stale decoder/session race - `fixed*`** - Session/decoder identity guards on callbacks and stdout; stop clears references.
- **DM-20 - webcam stop leaks vcam process - `fixed*`** - Helper killed after stdin end timeout if still exiting.
- **DM-21 - xdotool text option injection - `fixed*`** - Passes `--` before text.
- **DM-22 - input error detail dropped - `fixed*`** - `_inject` passes `r.detail` to `inputError`.
- **DM-23 - pulse monitor fallback uses default source/mic - `fixed*`** - Fallback source is `@DEFAULT_MONITOR@`; unit expectation updated.
- **DM-24 - desktop_audio stderr stops being drained - `fixed*`** - Stderr listener stays attached and drains after the header.
- **DM-25 - advanced_ssh forceCommand bypassed by shell - `fixed*`** - Rejects shell when forced command configured or allowlist present.
- **DM-26 - advanced_ssh idle end does not close client/pty - `fixed*`** - `endSession` ends client and kills pty.
- **DM-27 - advanced_ssh exec survives disconnect - `fixed*`** - Stream close kills proc; writes guarded.
- **DM-28 - phone_dav traversal via encoded slash/backslash and MOVE - `fixed*`** - Rejects `.`/`..`/slash/backslash/NUL segments and validates MOVE destination identically.
- **DM-29 - stale lastFrame after stream stop - `fixed*`** - `_stopLoop` clears cached `lastFrame`.
- **DM-30 - dispose kills helper before overlay/gate off acks - `open (needs approval)`** - `desktop/capture.js` untouched pending approval.
- **DM-31 - protected sweep continues after redMode off - `fixed*`** - Sweep rechecks `redMode` after each await before cover/gate work.
- **DM-32 - desktop_video permanently marks transient encoders failed, no startup timeout - `fixed*`** - Earlier failed encoders retry after cooldown; native/ffmpeg startup is bounded by timeout.
- **DM-33 - adbqr onPaired fires after cancel - `fixed*`** - Checks stopped after pairing await before callback.
- **DM-34 - scrcpy list jar shared concurrently - `fixed*`** - Unique list jar tag per invocation.
- **DM-35 - ssh_vnc duplicate disconnect events - `fixed*`** - Session map delete guards close emission; explicit disconnect deletes first.
- **DM-36 - ssh_vnc stale error listeners/unhandled post-connect errors - `fixed*`** - Reject listener removed on ready/connect; persistent no-op error handlers attached.
- **DM-37 - ssh_vnc host keys never persisted (TOFU defeated) - `fixed*`** - Host keys load/save atomically in `sshkeys/host-keys.json`.
- **DM-38 - ssh_vnc SFTP failure leaks SSH session - `fixed*`** - Connect failure disconnects SSH; SSH close cleans linked SFTP sessions.
- **DM-39 - ssh_vnc importKey can store/return private key as public - `fixed*`** - Rejects private keys and stores formatted public key.
- **DM-40 - ssh_vnc updateProfile unvalidated fields - `fixed*`** - Whitelists fields, type-checks port/arrays, preserves id.
- **DM-41 - pc_notifs malformed numeric entity crashes parse - `fixed*`** - Validates code point range and catches per row.
- **DM-42 - toast echo suppression key mismatch/truncation collision - `fixed*`** - Shared normalized key helper with explicit separator.
- **DM-43 - clippy elevated install path unquoted - `fixed*`** - Quotes install dir argument; native elevated arg list quoted.
- **DM-44 - clippy marks capture seen before successful parse - `fixed*`** - Updates `lastCapture` only after valid parse.
- **DM-45 - diagnostic bundle redacts policy.password boolean - `fixed*`** - Boolean values under secret-named keys preserved; credentials still dropped.
- **DM-46 - approve-hook fetch no timeout - `fixed*`** - Added 15s `AbortSignal.timeout`.
- **DM-47 - agent_panel secret masking misses common headers/tokens - `fixed*`** - Extended secret key pattern for authorization/cookie/bearer/access/session keys.
- **DM-48 - advanced_ssh authenticate accepts credential-less users - `fixed*`** - Returns false when neither password nor key configured.
- **DM-49 - watchClipboard(false) default holder cannot clear phone holder - `fixed*`** - Added `stopClipboard()` clearing all holders/timer; dispose uses it.
- **DM-50 - ssh_bastion unlimited channels/overwritten client tracking - `fixed*`** - Tracks target set, caps channels per session, ends targets on stop.
- **DM-51 - pc_media helper exit never restarts watcher - `fixed*`** - Helper failures clear proc/timer and restart while users remain.
- **DM-52 - coverChoice stale previous handle/hole - `open (needs approval)`** - `desktop/capture.js` untouched pending approval.
- **DM-53 - RedMode background sweep load - `open (needs approval)`** - `desktop/capture.js` untouched pending approval.
