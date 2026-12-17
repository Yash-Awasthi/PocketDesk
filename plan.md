# Transport performance plan (iroh / QUIC)

Goal: lower CPU per frame and latency on the iroh path without changing
what makes the transport distinct: dial by key, one uni stream per GOP with priority and reset, the
ack-based lag measure, and the ws-shaped socket surface the rest of the daemon relies on.

## Status

| Item | State |
| --- | --- |
| Chunked reads, coalesced writes | Done (`d8628f6`, large-frame read in `727fcc7`) |
| iroh-android 1.2.0 | Done (`d8628f6`) |
| Audio stream by capability | Done (`d8628f6`, control fallback and 64 KB cap in `727fcc7`) |
| Datagram pointer moves | Done (`d8628f6`, absolute moves only in `727fcc7`) |
| GOP ordering fix | Done (`727fcc7`) |
| Network change, delayed fallback | Implemented (`WsClient.onNetworkChanged`); not checked on a device |
| Bench after `727fcc7` | Done (B) |
| Datagram move ordering | Done (C) |
| Cached datagram size | Done (D) |
| GOP stream leak on fast keyframes | Done (E) |
| Flaky `smoke-chat` test | Done, hardened (F) |
| Node binding takes `Buffer` | Deferred (G) |

## Done

- **Chunked reads.** Shared 64 KB frame reader: `FrameReader` in `daemon/src/iroh_link.js`,
  `app/app/src/main/java/com/yasha/pocketdesk/FrameIO.kt`. A frame larger than the buffer reads its tail in one
  `readExact`. Length checked before buffering; EOF mid-frame emits nothing.
- **Coalesced writes.** `streamWriter` and the Kotlin outbox/upload loops write everything queued during an
  in-flight write as one `writeAll`.
- **iroh-android 1.2.0.** 16 KB-aligned natives from the AAR; custom rebuild, `pickFirsts` and
  `build-iroh-android.sh` removed.
- **Capabilities.** `caps` in `hello`/`welcome`; a feature is used only when both sides list it, so every mix of
  old and new builds keeps working on `pocketdesk/1`.
- **Audio stream.** One uni stream tagged u32 `0`, priority just below control. Falls back to control when
  the stream fails; drops sound past 64 KB of backlog instead of playing it late.
- **Datagram moves.** Only absolute `desktop_mouse` moves (no click, wheel, press, button) travel as
  datagrams, and the daemon accepts nothing else that way. Relative `remote_input` moves stay on control,
  since a lost delta is lost movement.
- **GOP ordering.** A GOP stream whose header arrives after a newer one is stopped instead of replacing it
  (`IrohClient._videoLoop`, `IrohLink.acceptVideo`), and a keyframe arriving while the previous stream is
  still opening closes that pending stream (`IrohSocket.sendVideo`, test `iroh-gop.unit.test.mjs`).
- **Datagram moves.** Sequence numbers on datagram moves; the daemon drops older moves. Datagram limit is
  cached per connection and refreshed on failure.
- **Flaky `smoke-chat`.** Removed fixed ports/home/data: dynamic ports, unique temp home/data and explicit
  secondary ports per test.
- **Bench, before `727fcc7`:** iroh P50 9.5 -> 8.6 ms, CPU 15.8% -> 13.0%; ws P50 0.5 ms, CPU 2.1%.
- **Bench after `727fcc7`:** iroh P50 8.9 ms, CPU 13.9%; ws P50 0.3-0.5 ms, CPU 1.9-2.3% (no regression).

Tests: `daemon/test/iroh-frames.unit.test.mjs`, `daemon/test/iroh-gop.unit.test.mjs`,
`daemon/test/iroh.test.mjs`, `daemon/test/iroh-pin.unit.test.mjs`,
`app/app/src/test/java/com/yasha/pocketdesk/FrameIOTest.kt`, `ProtocolTest.kt`.

## Open

### B. Bench after `727fcc7` — Done

Measured with the same settings:

- `node daemon/scripts/transport-bench.mjs --transport iroh --secs 30`
- `node daemon/scripts/transport-bench.mjs --transport ws --secs 30`
- Optional: `node daemon/scripts/transport-bench-matrix.mjs` for lossy/slow links (needs clumsy).

Expect equal or better P50 and CPU than 8.6 ms / 13.0%.

### C. Datagram move ordering — Done

Datagrams can arrive out of order (more so while multipath switches paths), which shows as brief cursor
jitter. Add a per-connection sequence number to datagram moves, and have the daemon drop any move older than
the last one it applied. Control moves need no number.

- `WsClient.kt` `sendPointer` (~731) — add `seq` only on the datagram path.
- `Protocol.kt` `desktopMouse` (~313) — or append the field in `sendPointer` to keep `Proto` unchanged.
- `daemon/src/iroh_link.js` `_datagramLoop` (~434) — keep the highest `seq` seen; drop lower ones.
- Test in `daemon/test/iroh.test.mjs`: a lower `seq` after a higher one is ignored.

### D. Cached datagram size — Done

`IrohLink.sendDatagram` (~94) calls `maxDatagramSize()` on every move, so two native calls per move on the UI
thread. Read it once per connection and refresh only when a send fails.

### E. GOP stream leak on fast keyframes — Done

`IrohSocket.sendVideo` (~512): `prev = this._gop` (~522) is read synchronously, but `this._gop` is set only
once the previous `openUni` resolves. If a second keyframe arrives before the first GOP stream has opened,
`prev` is null, so that stream is never finished or reset and its handle stays open until the connection
ends. Fix: keep the pending writer on the GOP record when it opens, and have the next keyframe finish or
reset whatever the chain produced, inside the `_opening` chain. Test: two keyframes back to back before any
await; both streams are closed and only the second carries later deltas.

### F. Flaky `smoke-chat` test — Done (hardened)

`daemon/test/smoke-chat.test.mjs` "a chat can start in its own worktree" failed once in the full suite
(`--test-concurrency=2`) and passes alone. Likely a shared temp directory or git worktree name between
concurrent tests. Find the shared resource and make it unique per test.

### G. Node binding takes `Buffer` — Deferred

Deferred: daemon CPU is not a constraint, and this is daemon-only. The phone uses `iroh-android`, which already
passes `ByteArray` as raw bytes, so it gains nothing. Revisit if daemon CPU on the iroh path becomes a problem.

`@number0/iroh` 1.2.0 `writeAll` rejects `Buffer` and `Uint8Array` (`Failed to get Array length`). Every write
still does `Array.from(batch)` (`iroh_link.js` ~246) and every read copies a number array
(`this.buf.set(data, ...)`, ~174). This is the largest remaining daemon CPU cost.

- Preferred: upstream PR to the iroh JS binding taking `Buffer`/`Uint8Array` for `write`, `writeAll`,
  `sendDatagram`, and returning `Buffer` from `read`, `readExact`, `readDatagram` (napi-rs supports both
  without a copy).
- Future option: a patched build of the binding pinned in `daemon/package.json` until upstream takes it.
- Then remove every `Array.from`, `[...Buffer.from(...)]` and number-array copy in `daemon/src/iroh_link.js`,
  and rerun B.

## Next

### 1. Version 1.0.0

Move every version from 0.11.2 to 1.0.0. `daemon/scripts/release.mjs` refuses a tag unless these all match:

- `VERSION`
- `daemon/package.json` and `daemon/package-lock.json` (both `version` fields): `npm version 1.0.0 --no-git-tag-version` in `daemon/`
- `app/app/build.gradle.kts`: `versionName = "1.0.0"`, and bump `versionCode` (27 -> 28)
- `native/Cargo.toml` `[workspace.package] version`, then `cargo update -w` in `native/` to refresh `native/Cargo.lock`

Check: `git grep -n "0\.11\.2"` finds nothing relevant; `daemon/test/release-version.unit.test.mjs` passes. Tagging `v1.0.0`
then runs `.github/workflows/release.yml`.

### 2. Have something like Skydive

Scope to be defined.

### 3. CI after the transport push

Fix whatever the CI run for the transport commits reports (`ci.yml`, `supply-chain.yml`, `goldens.yml`).
## Not worth changing

- The JSON keepalive in `iroh_link.js` and `WsClient.kt`: it is how the app notices a dead link and redials.
- Path polling every 3 s in `IrohLink.kt`: cheap.
- The LAN ws path (`daemon/src/server.js`, `daemon/src/http/transport.js`): compression is off already; not the
  bottleneck.

## Done when

- B shows no regression from 8.6 ms / 13.0% on iroh and none on ws.
- C to F fixed with tests; daemon tests, lint, format and typecheck pass; app unit tests, build and lint pass.
