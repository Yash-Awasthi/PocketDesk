# Round 2 — Android UI/native notes

Scope: `app/app/src/main/java/com/yasha/pocketdesk/ui/*` and `native/`. Read-only review; findings are candidates.

## Candidate findings

### R2-AU-01 — Connect screen local state lost when status leaves Disconnected
- Severity: high
- Files: `MainActivity.kt:304-314`, `ui/ConnectScreen.kt:210,215,219,232-244,265-282`, `WsClient.kt:365,576-577`
- Trigger: tap quick action or connect to unpinned URL while disconnected; `ws.connect()` sets Connecting, disposing disconnected `ConnectScreen` and mounting a new one in `NavDisplay`.
- Impact: `pendingQuick` and `trustFp` are lost; quick action falls back to Sessions and unpinned trust dialog never appears (stuck AwaitingTrust).
- Minimal repair: keep one ConnectScreen instance across status changes, or hoist pending quick/trust state to WsClient/MainActivity.
- Spot check: confirmed two different ConnectScreen call sites conditional on status.

### R2-AU-02 — H264Player dies permanently after MAX_FAILURES
- Severity: medium
- Files: `ui/H264Player.kt:30,34-41,51-57,83-88`, `ui/DesktopScreen.kt:137,805-812`
- Trigger: decoder create/configure fails >5 times; thread returns while `running=true`, `needConfig` stays true and dead player remains sink; later setCodec/feed `lost()` is suppressed.
- Impact: black picture until surface recreated.
- Minimal repair: mark dead/restart decode thread on feed/setCode or always call `onLost` when thread is dead.

### R2-AU-03 — Deferred decoder release races Surface release/new decoder
- Severity: medium
- Files: `ui/H264Player.kt:43-46`, `ui/DesktopScreen.kt:801-803,816-825`, `ui/PeerScreen.kt:194-197,204-211`
- Trigger: rotate/fold/layout change/dispose while decoding; `release()` only interrupts, callers immediately release Surface and may start second decoder on same texture.
- Impact: native codec uses destroyed surface / concurrent decoders.
- Minimal repair: join decode thread in `release()` (bounded) or release Surface from decode thread finally before returning.

### R2-AU-04 — Cancelled gestures leave held mouse/key/gamepad state
- Severity: medium
- Files: `ui/RemoteScreen.kt:126-138`, `ui/GamepadScreen.kt:79-93,152-158,190-214`, `ui/DesktopScreen.kt:409-415,438-443,601-610`
- Trigger: drag hold/button/stick/key held while leaving/backgrounding or pointerInput restarts on dims change; cancellation skips release callbacks.
- Impact: dangling held button/key/gamepad state on PC.
- Minimal repair: try/finally release in gesture loops plus Lifecycle/Disposable cleanup.

### R2-AU-05 — Pointer calibration key omits `desktopSource`
- Severity: medium
- Files: `ui/DesktopScreen.kt:217-225,252,673-676`, `WsClient.kt:807-813`
- Trigger: calibrate PC monitor then switch Sources/device; `pickSource()` resets monitor to 0 so calibration key collides; stale calibration offsets clicks or overwrites local calibration.
- Minimal repair: include `ws.desktopSource` in `calKey` and clear calibration on source change.

### R2-AU-06 — Opening Desktop overwrites PC clipboard with current phone clipboard
- Severity: medium
- Files: `ui/DesktopTransfer.kt:58-59,80-98`
- Trigger: phone clipboard non-empty; initial focus emission sees timestamp != -1 and sends current phone clip to PC.
- Minimal repair: seed seenStamp/seenText at effect start and sync only subsequent changes.

### R2-AU-07 — Duplicate-path uploads collide and hang/corrupt
- Severity: medium
- Files: `WsClient.kt:916,930-931,963-965,1009-1020`, `ui/DesktopTransfer.kt:115-126`, `ui/FilesScreen.kt:131-146`
- Trigger: two selected files same display name, same file uploaded twice before finish;`transfers[remotePath]` overwrites first upload without completing it; both write same PC path with append=false; acks misroute.
- Minimal repair: unique transfer ids/rids or fail/reject existing path; uniquify names against in-flight uploads.
- Status: overlaps R2-AK-07; UI caller makes collision likely.

### R2-AU-08 — Freebuff config load overwrites typing / error clears editor
- Severity: medium
- Files: `ui/FreebuffScreen.kt:48,59-63,111,144-170`, `WsClient.kt:1427-1434`
- Trigger: type before fb_config_get reply, or read error response; content assigned over edits, error gives `(name, "")` clearing field and `configError` never set.
- Minimal repair: loading state disables editing/Save until loaded; preserve edits/assign only initial load; surface error to configError.

### R2-AU-09 — Voice approval can decide a different proposal
- Severity: medium
- Files: `ui/ApprovalCard.kt:53-67,90-97`, `ui/ChatScreen.kt:350-352`
- Trigger: proposal A replaced by B in same composition slot/list reorders while speech activity open; launcher callback captures latest `p` and applies spoken decision to B.
- Minimal repair: capture proposal id at launch and resolve by id in callback; key inline approval items by p.id.

### R2-AU-10 — PcSpeaker state not reconciled with reconnect/daemon reply
- Severity: medium
- Files: `ui/DeckScreen.kt:99,158-191`, `WsClient.kt:215,637,1155-1184`, `daemon/src/handlers/remote.js:393-415`
- Trigger: switch PC/reconnect with speaker on; daemon listener is per-socket and welcome doesn't re-enable `pc_audio`; Mac ok:false ignored so switch remains on.
- Minimal repair: handle pc_audio response/error in WsClient, re-announce on welcome or reset PcSpeaker on close.

### R2-AU-11 — Native vcam GPU publisher leaks keyed mutex on error
- Severity: medium
- File: `native/vcam/src/gpu.rs:367-396`
- Trigger: after `acquire`, `GetImmediateContext()?` or later error returns before `ReleaseSync(1)`, leaving slot mutex locked.
- Impact: camera reader can no longer take slot; repeated failures wedge slots.
- Minimal repair: ensure ReleaseSync in all paths like `GpuReader::refresh` does.

### R2-AU-12 — Back in open chat exits to Sessions instead of chat list
- Severity: low
- File: `ui/ChatScreen.kt:199-253,534`
- Trigger: open chat from Chats then system Back; MainActivity back() switches root tab to Sessions instead of closing chat.
- Minimal repair: `BackHandler` in ChatScreen when openChatId != null.

## Minor observations
- FilesScreen `pendingOps` never recovers if fs_result lost after disconnect.
- DirPickerDialog ignores ws.fsError (stale loading/list).
- SessionsScreen restart phase reacts to any Failure and stays Requested if send fails.
- `ws.thumbs` never evicted/invalidated.
- `vcam` `IMFActivate::ShutdownObject`/`DetachObject` return `E_NOTIMPL`.

## Checked with no regression
First-round AU-01..AU-16 rechecked; fold math, DesktopKeyboard, RecordingPlayer/TerminalScreen, RemoteScreen air mouse, Gamepad math, Ssh dialogs, Approval voice parser, CodecSupport, TouchGestures/HostKeys, pad/main helpers, vcam-host/shm bounds.
