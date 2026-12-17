# Round 2 — Android core/hub notes

Scope: `app/app/src/main/java/com/yasha/pocketdesk/*.kt` and `hub/*` (excluding `ui/`). Read-only review; findings are candidates.

## Candidate findings

### R2-AK-01 — `IrohLink.close()` leaks the shared Node lease
- Severity: high
- File: `IrohLink.kt:184-190, 248-256, 53-54`
- Trigger: local teardown/close/replacement calls `close()`, which sets `closed` and cancels scope without releasing `lease`; `finish()` early-returns because `closed` is already true. Also a close between `acquire()` and `lease = epLease` orphans it.
- Impact: Node endpoint refcounts never reach zero; stale endpoints never shut down; network changes leak endpoints.
- Minimal repair: single teardown path releasing `lease` exactly once in both `close()`/`finish()`, and re-check `closed` after acquire.
- Spot check: confirmed `close()` has no lease release.

### R2-AK-02 — Screen-share resize path stalls after rotation
- Severity: high
- File: `ShareService.kt:97-110`
- Trigger: resize replaces encoder and calls `PhoneShare.started` without requesting a keyframe; daemon resets `_phoneNeedKey = true` on start and drops frames until a fresh config/keyframe.
- Impact: PC viewer freezes/black-screens after rotation until another keyframe.
- Minimal repair: call `enc.keyframe()` after `PhoneShare.started(...)`, mirroring initial start path; or announce before attaching/starting encoder.
- Spot check: confirmed resize path lacks `enc.keyframe()`.

### R2-AK-03 — Replacing a Peer viewer stops active PhoneShare
- Severity: medium
- File: `Peer.kt:298-328`
- Trigger: `welcome()` closes old channel before creating replacement; old channel's close callback runs while `channel === ch` and posts `PhoneShare.stop(app)`.
- Impact: an active screen share stops when a second peer connects/replaces.
- Minimal repair: detach old channel before closing (`val old = channel; channel = null; old?.close()`) or generation/replacing guard.
- Spot check: confirmed order.

### R2-AK-04 — Peer host runs input/keyframe on IO thread
- Severity: medium
- File: `Peer.kt:303-317`
- Trigger: `Channel.readLoop` on IO invokes `ControlService.instance?.input(m)` and `PhoneShare.service?.keyframe()` directly.
- Impact: concurrent unsynchronized accessibility/service mutation racing with main/PC paths.
- Minimal repair: route those branches through `Peer.ui { ... }` like hello handling.

### R2-AK-05 — Peer connect/disconnect generation race
- Severity: medium
- File: `Peer.kt:82-113`
- Trigger: disconnect/connect toggles `joinGen` (plain Long) and clears `join` outside connect's synchronized block; race can assign `join` after disconnect.
- Impact: live encrypted channel remains after UI close, peer keeps streaming/controls.
- Minimal repair: volatile/AtomicLong generation and mutate generation + join under same lock; recheck after assign.

### R2-AK-06 — ServerBook update writes empty list over unreadable stored book
- Severity: medium
- Files: `MainActivity.kt:361-365`, `ServerBook.kt:33-36`
- Trigger: stored `servers` exists but Vault/decrypt/JSON decode yields empty; `ServerBook.update` writes encoded `next` unconditionally (`"[]"`), losing saved PCs.
- Minimal repair: inspect raw stored value; refuse write when present-but-undecodable; propagate/log `Vault.put` false.
- Spot check: confirmed unconditional put.

### R2-AK-07 — Concurrent same-path transfers clobber each other
- Severity: medium
- Files: `WsClient.kt:930-934,963-965`, `PcFilesProvider.kt:129-156`
- Trigger: two downloads/uploads same remote path; `transfers[remotePath] = t` silently replaces first without completing it; cancelDownload removes active second transfer; upload stream leaks.
- Minimal repair: fail/remove existing transfer before replace (or reject/queue), or key by request owner/id.
- Spot check: confirmed map overwrite and cancel by path.

### R2-AK-08 — `PcFilesProvider.renameDocument` does not sanitize display name
- Severity: medium
- Files: `PcFilesProvider.kt:90-91,105-110`
- Trigger: SAF client renames to `../moved` or `../sub/name`; createDocument sanitizes but renameDocument passes raw displayName to `child`.
- Impact: file moved outside chosen folder into another allowed home path.
- Minimal repair: apply same sanitization as createDocument and reject empty/`.`/`..`.
- Spot check: confirmed raw use.

### R2-AK-09 — Connection password / TOTP state leaks across connect to another PC
- Severity: medium
- File: `WsClient.kt:354-371,726-744,1158-1160`
- Trigger: after connecting to PC A with connection password, `connect()` to PC B keeps `connPassword`, `passwordNeeded`, `totpNeeded`; A's password is sent to B and failed attempts consume B's pairing budget.
- Minimal repair: clear those states on new user-initiated `connect()`; preserve reuse only for reconnect within same session.
- Spot check: confirmed connect does not clear.

### R2-AK-10 — Upload source reads still happen on main thread
- Severity: medium
- File: `WsClient.kt:958-965,1044-1077,1091-1099`
- Trigger: `uploadFile` runs on main handler; `openSource()` and `stream.read(192 KB)` execute on main for initial/resume chunks, blocking UI for slow SAF/cloud providers.
- Minimal repair: read/seek on IO/worker thread and post chunk/send decision to main.

### R2-AK-11 — PcFilesProvider download queue is unbounded
- Severity: medium
- File: `PcFilesProvider.kt:134-149`
- Trigger: fast PC sends chunks faster than phone storage; `queue.put` into unbounded `LinkedBlockingQueue` grows with whole file.
- Impact: OOM on large files.
- Minimal repair: bound queue/in-flight chunks and request next chunk after writer consumes.

### R2-AK-12 — Trust resolution reconnects to USB loopback instead of saved LAN URL
- Severity: medium/low
- Files: `WsClient.kt:471-484,354-374`, `ui/ConnectScreen.kt:300-303`
- Trigger: first-time unpinned PC over USB loopback (`activeUrl=wss://127.0.0.1:...`); trust persist matches `ws.activeUrl` vs saved LAN URL, so pin is not saved; `resolveTrust(true)` reconnects with loopback as `lanUrl`.
- Impact: loses saved LAN route/pin after USB unplug/network change.
- Minimal repair: persist/match trust against saved `lanUrl`/`serverUrl` and reconnect with saved URL+pin+fallback.
- Spot check: confirmed trust match uses activeUrl.

## Minor observations
- `hub/Device.kt` `Find.answer` has an uncancelled 30s stop runnable and no serialization; old timer can stop newer ring.
- `hub/Device.kt` `ClipSync.fromPc` decodes/writes clipboard PNG on main.
- `Sms.start`/`Media.start` can add duplicate observers/listeners on repeated start.
- `LinkService` standalone allow/deny may not call `stopSelf()`.
- `ServerBook` ignores false returns from `Vault.put`.

## Checked with no confirmed defects
PhoneStorage confinement/rename/read/write, RootPanes slot reservation, Protocol message shapes, Pairing/TLS/Vault/Wake/ReconnectPolicy/ConnectRoute/AppLock, LinkService foreground/status, AutoConnect/BootReceiver, WsClient welcome one-shot updates/refusal cleanup/keepalive, hub routing/notifications/telephony/toggles/grant/battery/photos.
