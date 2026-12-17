# Daemon handlers audit

Scope: `daemon/src/handlers/*.js`. IDs are stable for review.

## `agents.js`

- **DH-01 - `prompt_enqueue` path traversal/orphan attachments - `partial*`**
  - Severity: high
  - Lines: 391-397
  - Problem: `chatId` from `msg.id` passed to `chat.saveAttachments` before checking chat exists; `../` escaped attachments dir.
  - Status: `saveAttachments` now rejects non-child paths via resolved-parent check, so traversal write is blocked. Still needs decision on validating chat existence (`c999` test currently enqueues unknown id).
- **DH-02 - `chatmsg` silently drops prompts while waiting - `fixed*`**
  - Severity: medium
  - Lines: 214-238
  - Problem: only rejected `running`; waiting/live proc returned false from `chat.sendUserMessage` and handler ignored result.
  - Status: handler now rejects `c.proc || running || waiting`. Consider also checking `sendUserMessage` return value.

## `computers.js`

- **DH-03 - Replacing non-raw link emits false `pc_closed` - `fixed*`**
  - Severity: high
  - Lines: 124-127, 148-170
  - Problem: old link quiet flag checked only in raw branch; non-raw close tells new owner PC disconnected.
  - Fix applied: both branches gated on `!l.quiet`.
- **DH-04 - No timeout waiting for `welcome` after socket opens - `fixed*`**
  - Severity: high
  - Lines: 63-181
  - Problem: stalled peer leaves promise/socket forever; pc_add/connect/KVM apply hang.
  - Fix applied: 8s welcome timer clears on welcome/close/error, closes socket and rejects.
- **DH-05 - `pc_remove` closes only requester-owned links - `fixed*`**
  - Severity: medium
  - Lines: 245-254
  - Problem: other clients/KVM keep authenticated link open after removal.
  - Fix applied: closes matching links across every connected socket, marking each quiet.

## `remote.js`

- **DH-06 - Explicit `viewOnly` lost after pause/re-enable - `fixed*`**
  - Severity: high
  - Lines: 74-83, 110
  - Problem: control toggle resets `_viewOnly=false`; `_viewOnlyForced` never set from `msg.viewOnly`.
  - Fix applied: remember `_requestedViewOnly` and reapply on control change.
- **DH-07 - Non-desktop control handlers ignore `ws._viewOnly` - `fixed*`**
  - Severity: high
  - Lines: 404-406, 449-461, 521-555, 252-286
  - Problem: gates only check `controlAllowed`/never-set `_viewOnlyForced`; view-only socket can send input/clipboard/URLs/settings.
  - Fix applied: added `canControl` including `_viewOnly`/`_viewOnlyForced`; applied to handoff, deck_key, remote_input, clippy_*, monitor rename/order, clipboard_get.
- **DH-08 - `clipboard_get` exposes clipboard to view-only viewers - `fixed*`**
  - Severity: high
  - Lines: 484-486
  - Problem: checks `watching(ws)` only while broadcasts skip view-only.
  - Fix applied: clipboard_get now requires `canControl` in addition to watching.
- **DH-09 - Watcher cleanup race during encoder startup - `fixed*`**
  - Severity: high
  - Lines: 151-180, 207-221
  - Problem: listener attached after awaits; disconnect during startup leaves dead socket and encoder running.
  - Fix applied: video close hook attached before await; JPEG start checks socket open after await and stops orphan frame stream.
- **DH-10 - Switching to audio-only/view-only leaves keys/buttons held on PC - `fixed*`**
  - Severity: high
  - Lines: 109-125
  - Problem: no `release(ws)` when transitioning modes or becoming view-only.
  - Fix applied: `release(ws)` on view-only transitions and audio-only branch.
- **DH-11 - `stopFrameStream` kills another watcher with same client ID - `fixed*`**
  - Severity: medium
  - Lines: 124, 321-322
  - Problem: old socket desktop_stop stops new connection stream sharing `_clientId`.
  - Fix applied: `stopFrameStreamFor(ws)` checks remaining desktop watchers by clientId before stopping.
- **DH-12 - `desktop_start` does not clear old mode memberships - `fixed*`**
  - Severity: medium
  - Lines: 117-125, 151-231
  - Problem: switching JPEG/H264/audio leaves socket in old sets; stale frame stream/audio continues.
  - Fix applied: start removes socket from video/desktop watchers and audioListeners before entering requested mode.

## `sources.js`

- **DH-13 - `viewOnly` ignored for `adb:` and `share` sources - `fixed*`**
  - Severity: high
  - Lines: 49-82, 108-114
  - Problem: start does not set `ws._viewOnly`, returns `false`, input gate ignores it.
  - Fix applied: non-local starts store viewOnly, return it, and routed input gate rejects viewOnly sockets.
- **DH-14 - Switching from local audio-only does not stop audio listener - `fixed*`**
  - Severity: medium
  - Line: 48
  - Problem: only checks video/desktop watcher sets, not `ctx.audioListeners`.
  - Fix applied: checks `audioListeners` too before calling local `desktop_stop`.

## `phone.js`

- **DH-15 - Any authenticated non-phone socket can become shared phone - `fixed*`**
  - Severity: high
  - Lines: 194-212
  - Problem: `phone_share_start` does not require `ws._android`; PC can claim shared phone and become storagePhone.
  - Fix applied: requires Android socket and valid dimensions (1..8192).
- **DH-16 - Phone input bypasses control pause - `fixed*`**
  - Severity: high
  - Lines: 230-233, 254-256
  - Problem: `phone_input`/`phone_switch` in PAUSE_ALLOWED but relay never checks controlAllowed/viewOnly.
  - Fix applied: relay rejects when control paused or viewOnly flags set.
- **DH-17 - Mutating phone file ops bypass control pause - `fixed*`**
  - Severity: high
  - Lines: 82, 235-245
  - Problem: `phone_fs` write/mkdir/delete/rename allowed while paused via PAUSE_ALLOWED.
  - Fix applied: only list/read allowed when control is paused; mutation requires control.
- **DH-18 - `shareFeed.input` accepts null/empty coordinates and unbounded fractions - `fixed*`**
  - Severity: medium
  - Lines: 42-67
  - Problem: `Number(null)=0`, fractions not clamped, swipe targets unchecked.
  - Fix applied: strict finite number check and clamp `fx`/`fy` to 0..1 before tap/move/swipe.

## `phone_adb.js`

- **DH-19 - `adb_fs` rename destination allows `..`/backslash traversal - `fixed*`**
  - Severity: high
  - Lines: 969-971, 1028-1030
  - Problem: only source path checked; destination escapes `/sdcard`.
  - Fix applied: shared safe relative-path normalization validates source and destination (backslash, NUL, `..`), then prepends `/sdcard`.
- **DH-20 - `adb_fs` delete/rename can target `/sdcard` root - `fixed*`**
  - Severity: critical
  - Lines: 968-971, 1025-1030
  - Problem: `path:"/"` resolves to root; delete runs `rm -rf /sdcard`.
  - Fix applied: delete and rename refuse source or destination resolving to `/sdcard`.
- **DH-21 - `adb_fs` list hides missing directories as empty - `fixed*`**
  - Severity: low
  - Line: 982
  - Problem: trailing `; true` masks `cd` failure.
  - Fix applied: `cd <dir> || exit 1` before the listing loop.
- **DH-22 - `adb_fs` read accepts negative offset and ignores dd failure - `fixed*`**
  - Severity: medium
  - Lines: 994-1008
  - Problem: negative `off`, negative modulo slice, no `r.code` check.
  - Fix applied: clamp offset to non-negative integer, throw on non-zero `dd` exit code.
- **DH-23 - Upload temp files collide and leak - `fixed*`**
  - Severity: medium
  - Lines: 1011-1019, 1111-1118
  - Problem: single temp name per client; abandoned/failed chunk uploads leak; client id in path unsanitized.
  - Fix applied: hashed unique temp path per client+target, cleanup in finally after push, old temp files pruned opportunistically after one hour.
- **DH-24 - `adb_push` accepts `..` name; media scan failure fails successful upload - `fixed*`**
  - Severity: medium
  - Lines: 1109-1126
  - Problem: basename `..` accepted; scanner failure caught by outer catch after push; `st.serial` mutable.
  - Fix applied: reject `.`/`..` names; capture serial once; scan failure ignored; temp removed in finally.
- **DH-25 - `control()` publishes session before startup and poisons cache - `fixed*`**
  - Severity: high
  - Lines: 388-406
  - Problem: `st.clip = s` before `start()`, concurrent callers get unstarted session; failure leaves broken session cached.
  - Fix applied: in-flight `clipStarting` promise, assign `st.clip` only after start resolves, stop/clear on failure.
- **DH-26 - `open()` does not stop failed session on startup error - `fixed*`**
  - Severity: medium
  - Lines: 318-325
  - Problem: failed `start()` leaves forward/remote process/jar behind.
  - Fix applied: catch stops and clears the session before deleting the view.
- **DH-27 - `open()` reuses view without checking serial - `fixed*`**
  - Severity: medium
  - Lines: 246-250
  - Problem: reuse predicate ignores serial and mode-defining options; multiple phones can share view.
  - Fix applied: reuse predicate now includes `v.serial === serial`; kind/app-package checks remain.
- **DH-28 - Negative fps/mbps/maxSize reach scrcpy args - `fixed*`**
  - Severity: medium
  - Lines: 149, 260-269
  - Problem: only upper bounds; zero/negative allowed.
  - Fix applied: fps/bitrate/maxSize clamped to positive bounded ranges here and in `bridge.openFeed`; screen maxSize 0 remains "use scrcpy default".
- **DH-29 - Gamepad/key state on shared control not released on socket close - `fixed*`**
  - Severity: medium
  - Lines: 761-789, 311-315
  - Problem: pads owned globally by pad index, held keys per ws only for type; disconnect leaves phantom pad/held keys.
  - Fix applied: per-socket pad ownership with reference check before destroy; socket close hook releases held keys, owned pads, and views.

## `kvm.js`

- **DH-30 - `kvm_in` accepts input from any authenticated socket and ignores viewOnly - `fixed*`**
  - Severity: high
  - Lines: 436-475
  - Problem: only checks controlAllowed/never-set forced flag; any socket can hijack recv owner input.
  - Fix applied: rejects viewOnly and non-PC platform sockets (`ws._platform` recorded at auth); KVM enter still reports refusal.
- **DH-31 - `ownerFor` deletes newer link when old link closes - `fixed*`**
  - Severity: high
  - Lines: 154-169, 306-310
  - Problem: pc_closed unconditionally deletes target; old close can delete replacement.
  - Fix applied: each link stores its owner object and close only deletes when identity still matches.
- **DH-32 - Concurrent `apply()` duplicates links/helpers - `fixed*`**
  - Severity: high
  - Lines: 284-343
  - Problem: no in-flight guard; helper assigned after await, orphan helper leak.
  - Fix applied: `apply()` serializes through shared `applyInFlight` promise around `doApply()`.
- **DH-33 - Async `cross` can send enter after home - `fixed*`**
  - Severity: medium
  - Lines: 238-259
  - Problem: home event during await sets away false, cross continuation still sends enter/ping/carry.
  - Fix applied: re-check `st.away && st.active === link.target` after each await before sending input/carry.

## `ssh.js`

- **DH-34 - `sshserver_user_add` leaks password hash - `fixed*`**
  - Severity: high
  - Line: 126
  - Problem: registerUser returns object with `passwordHash`, sent directly to client.
  - Fix applied: reply strips `passwordHash`.
- **DH-35 - `profile_update` accepts arbitrary fields - `fixed*`**
  - Severity: medium
  - Lines: 204-210
  - Problem: unvalidated updates can overwrite id/connectCount/prototype pollution.
  - Fix applied: handler whitelists and type-checks mutable fields, preserving id and unknown fields.

## `pc_pad.js`

- **DH-36 - Helper spawn failure unhandled error event - `fixed*`**
  - Severity: high
  - Lines: 21-35
  - Problem: `proc` has no `error` listener; spawn failure crashes daemon.
  - Fix applied: error handler records error and clears proc/ready/owners; exit only clears matching proc and preserves last error.
