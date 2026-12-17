# Android core Kotlin audit

Scope: `app/app/src/main/java/com/yasha/pocketdesk` top-level package, excluding `ui/`. IDs are stable for review. Completed items are marked `fixed*`.

## High priority

- **AK-01 - `PcFilesProvider.openDocument("rw")` can truncate PC file; fetch blocks 10 min - `fixed*`**
  - Files/lines: `PcFilesProvider.kt:65-78, 119-127`
  - Problem: cache file created before download; timeout failure ignored when `writing` true, empty cache uploaded on close; `createDocument` ignores await result.
  - Fix applied: reading modes always require successful fetch; write-only truncates; temp `.part` file only renamed on success; timeout cancels download; create waits and treats timeout as error.
- **AK-02 - Offline/first-send-failure transfers hang forever - `fixed*`**
  - Lines: `WsClient.kt:899-934, 533-540, 997-1022, 962-973`
  - Problem: download ignores readFileChunk false and paused flag blocks resume; upload ignores sendNext/writeFileChunk failure, leaves InputStream transfer forever.
  - Fix applied: initial/chunk sends check result and fail+remove; `sendNext` fails on `writeFileChunk` false; resume always revisits pending transfers; transfer map cleaned.
- **AK-03 - RootPanes reuses slot before old pane async close kills new pane - `fixed*`**
  - Lines: `RootPanes.kt:135-161`
  - Problem: release spawns thread sending `close <slot>` after new pane `open <slot>`; old close tears down new pane and leaks old display.
  - Fix applied: closing slots are reserved until background release completes; new panes allocate a different slot (1..250).
- **AK-04 - `MainActivity.foreground` defaults true, breaks background starts/notifications/share - `fixed*`**
  - Files/lines: `MainActivity.kt:369-370`, `LinkService.kt:56,78-79`, `PhoneShare.kt:47`
  - Fix applied: defaults false; true only between onStart/onStop.
- **AK-05 - Issued token/iroh update reapplied on recomposition; book writes racy - `fixed*`**
  - Lines: `MainActivity.kt:167-174, 357-364`; `ui/ConnectScreen.kt:200,221-224,259-262`
  - Problem: process-lived properties re-run effects overwriting newer saved entry; whole-book writes race with IO updateBook.
  - Status: token/iroh updates are one-shot cleared; all ServerBook reads/writes go through the shared synchronized lock with read-modify-write `update()`.
- **AK-06 - `Peer.stopHost` stops active PC screen share - `fixed*`**
  - Files/lines: `Peer.kt:67-73`, `ui/PeerScreen.kt:55-61`
  - Problem: unconditional `PhoneShare.stop` if sharing even when peer host was not owner.
  - Fix applied: stop PhoneShare only when peer host had a viewer channel.
- **AK-07 - `PhoneStorage` rename targets root and overwrites; symlink resolution - `fixed*`**
  - Lines: `PhoneStorage.kt:68-69, 77-81`
  - Problem: rename root allowed, existing destination replaced, canonical path follows symlinks for delete/rename.
  - Fix applied: leaf resolver refuses storage root and escapes, rename refuses existing/symlink target and link source, delete removes symlink itself.
- **AK-08 - Shared Iroh Node shutdown kills peer link - `fixed*`**
  - Lines: `IrohLink.kt:254-330`
  - Status: endpoints are leased/ref-counted; network change marks stale endpoints and shuts them down only after their last lease releases.
- **AK-09 - `IrohLink.finish()` leaks native conn; `sendVideo` pump race - `fixed*`**
  - Lines: `IrohLink.kt:236-241, 116-170`
  - Problem: finish never closes QUIC connection; plain bool `uploading` allows two pump coroutines; streams not closed on pump exit.
  - Fix applied: finish closes conn/uploads; pump start uses AtomicBoolean CAS and finally finishes/closes all streams.
- **AK-10 - `onFChunk` writes sink on main thread and exceptions stall transfer - `fixed*`**
  - Lines: `WsClient.kt:936-960`, `PcFilesProvider.kt`
  - Status: decode/sink exceptions remove transfer/call onDone; PcFilesProvider queues chunks to a writer thread so disk I/O stays off main.
- **AK-11 - Refusal closes leave paused transfers to resume later - `fixed*`**
  - Lines: `WsClient.kt:420-435, 574-590`
  - Problem: 4xxx refusal branches skip `failTransfers`, so stale transfers resume on next connection.
  - Fix applied: both iroh and WS refusal branches call failTransfers.
- **AK-12 - Peer touches Compose state/ControlService/PhoneShare from IO threads - `fixed*`**
  - Lines: `Peer.kt`
  - Status: Peer state/service callbacks are marshalled through the main Handler.
- **AK-13 - Peer Channel lifecycle races - `fixed*`**
  - Lines: `Peer.kt`
  - Status: join generation guards late dials, channel close uses AtomicBoolean compareAndSet, and channel callbacks post UI changes to main.

## Medium priority

- **AK-14 - PC clipboard image echoed back (ping-pong) - `fixed*`**
  - Lines: `hub/Device.kt:345-360, 362-387`
  - Problem: png branch does not update `last`, listener sends phone_clip back; daemon rebroadcasts.
  - Fix applied: png branch sets `last` to FileProvider URI before setting clipboard.
- **AK-15 - Initial screen share can drop codec config before start - `fixed*`**
  - Lines: `ShareService.kt:63-74, 127-131, 186-233`
  - Problem: encoder drain starts before phone_share_start; initial config dropped, viewer waits for keyframe.
  - Fix applied: initial start calls `enc.keyframe()` immediately after `PhoneShare.started`.
- **AK-16 - `usbProbe`/`reconnectNow` can leave two live transports - `fixed*`**
  - Lines: `WsClient.kt:329-345, 411-451`
  - Status: `open()` tears down old socket/iroh link; `usbProbe` snapshots state/decides on main and probes socket on IO.
- **AK-17 - Iroh path polling failure tears down link; off-main state writes - `fixed*`**
  - Lines: `IrohLink.kt:69-74`, `WsClient.kt:419`
  - Fix applied: polling wrapped in runCatching; onPath updates marshalled to main.
- **AK-18 - PcFilesProvider cache filename includes full display name - `fixed*`**
  - Line: `PcFilesProvider.kt:67`
  - Problem: long PC filenames exceed Android NAME_MAX.
  - Fix applied: cache file uses hash plus short sanitized extension only.
