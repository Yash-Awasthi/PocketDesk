# PocketDesk audit and repair plan

Status: first and second codebase audits complete; second-round safe repairs implemented, verified, and committed (no push). Remaining work is explicitly listed below.

## Constraints

- Repairs and improvements only; no feature deletion, no elevation/workaround removal, no capture-methodology changes.
- Desktop capture boundary: `daemon/src/desktop/*`, `desktop_capture.js`, `desktop_video.js`, and `desktop_audio.js` are touched only for the approved repair subset.
- Left out by explicit instruction (do not change for now):
  - **DM-30** — desktop dispose vs helper/overlay/gate acknowledgement timing.
  - **DM-52** — `coverChoice` stale previous handle/hole (needs intended-behavior verification).
  - **DM-53** — RedMode background sweep load/lifetime.
  - **DC-18** — RedMode protected sweep retrying a dead helper.
- Full daemon suite, daemon lint/format/typecheck, Android compile/unit tests, and native Rust checks must pass before closing a repair batch.

## Completed work

### First-round audit
- Findings and statuses: `docs/audit/*.md`.
- Initial repair batches committed in `4a00abf` and `2adde14`.
- Approved desktop repair subset committed in `f099a4e`, `f7eb923`, `f54ab66`, and docs/logs in `8951eb5`:
  - DM-03/04/05/06/07/17/18/22/23/24/29/31/32/49.
  - Capture logic preserved; DM-30/52/53 and DC-18 explicitly left open.

### Second-round audit
- Full-codebase investigation across six areas: daemon core/state, handlers/HTTP/CLI, media/phone/SSH, Android core/hub, Android UI/native, cross-cutting/tests/scripts.
- Notes: `docs/audit/round2/` (`README.md` plus six area files).

### Second-round repair pass (committed with this plan)
Fixed:
- Daemon core/state: chat stdin EPIPE guard, mention cwd confinement, hook proposal provenance, corrupt agent-info/vault/Freebuff state guards, scheduler busy-chat retry, git helper hardening, token persistence condition, shared profile root relocation, `desktop_nav` policy, view-only/policy gates, phone/ADB/clipboard/clippy/KVM/display/computer controls, CLI stop verification, doctor manifest/log discovery, logger peer address, duplicate session hook removal.
- Daemon media/SSH: VNC buffered-byte handoff and OpenSSL 3 DES fallback, advanced SSH stop cleanup, orphan encoder/session guards, ADB startup/input ownership, KVM apply/helper/release fixes, power assertion lifecycle, bastion stream cleanup, view-only capture checks.
- Android: Iroh Node lease release, resize keyframe, Peer viewer/input/generation fixes, ServerBook corrupt-book guard, SAF name sanitization/rename safety, connection password reset, transfer collision handling, ConnectScreen state preservation, H264 recovery/release join, clipboard initial seed, Freebuff config loading, voice approval proposal binding, Chat back handling, calibration source key, protocol version/reporting.
- Native/installer: vcam GPU keyed-mutex release, launcher TLS detection, protected/console native helper copy.
- Tests/scripts: path-safe test repository root.

Verification:
- Daemon `npm run check` and `npm run typecheck`: pass.
- Daemon full suite: 205 pass, 0 fail (`docs/audit/verification.md`).
- Android `:app:compileDebugKotlin :app:testDebugUnitTest`: BUILD SUCCESSFUL.
- Native `cargo check -p pocketdesk-pad -p pocketdesk-vcam`: pass.

## Remaining work

### Deferred round-2 items (safe follow-up candidates)

1. **R2-DC-12 — old master-token sockets keep receiving broadcasts after rotation.**
   - Why deferred: changing credential lifecycle across pairing/console auth and subscription pushes needs a dedicated auth/broadcast test matrix.
   - Planned repair: close old `_authMaster` sockets on rotation (excluding the pairing socket), or revalidate credential version before broadcast/send; add rotation/revocation tests.

2. **R2-AK-10 — Android uploads still read source streams on the main thread.**
   - Why deferred: upload state (`transfers`, acks, offsets, reopen/skip) is main-thread-owned; moving source reads needs a coordinated IO handoff to avoid races/corrupt uploads.
   - Planned repair: read chunks and resume/skip on `Dispatchers.IO`, post decisions/acks back to main, keep transfer table ownership single-threaded; test large/slow provider uploads.

3. **R2-AK-11 — `PcFilesProvider` download queue is unbounded.**
   - Why deferred: needs backpressure protocol changes between `WsClient` and provider writer thread rather than a local queue cap that could block the main thread.
   - Planned repair: bound in-flight chunks and request the next `fread` only after the writer consumes the previous one; test large-file transfers under slow storage.

4. **R2-AU-04 — cancelled gestures can leave held mouse/key/gamepad state.**
   - Why deferred: spans multiple Compose gesture loops/lifecycle hooks; needs `try/finally` release and lifecycle cleanup without regressing drag/swipe/hold behavior.
   - Planned repair: release held state in gesture `finally` blocks plus screen/app lifecycle disposal; verify touch, mouse, gamepad, and desktop focus flows.

5. **R2-AU-10 — `PcSpeaker` is not reconciled on reconnect/daemon refusal.**
   - Why deferred: daemon listener is per-socket and `PcSpeaker` is global UI state; a correct fix needs reconnect re-announce and a transport-to-UI denied/reset path.
   - Planned repair: re-send `pc_audio` on welcome when enabled, handle `pc_audio` error in `WsClient`, reset speaker state on refusal/disconnect; test reconnect and Mac refusal.

6. **R2-CC-07 — vcam elevated register uses user-creatable ProgramData directory.**
   - Why deferred: requires verified elevated Windows ACL ownership/reparse hardening in Rust; a bad ACL change can break webcam registration or weaken security.
   - Planned repair: reject reparse points/non-admin ownership, create/take ownership with Administrators+SYSTEM ACLs, verify source/destination ACLs, clean stale versioned DLLs.

7. **R2-CC-08 — Unix installer custom path/environment variables are inconsistent.**
   - Why deferred: needs one canonical contract across `install.sh`, service/plist templates, CLI wrapper, and uninstall; changing casually can break existing installs.
   - Planned repair: standardize on one home variable/path derivation, validate `--dir` argument, add static installer tests.

### Approval-gated / left-out items
- **DM-30** — desktop dispose vs helper/overlay/gate acknowledgement timing.
- **DM-52** — `coverChoice` stale previous handle/hole.
- **DM-53** — RedMode sweep lifetime/load.
- **DC-18** — RedMode sweep retrying a dead helper.

These touch capture/RedMode methodology and remain open until explicit approval.

### Low-priority unranked observations
- `Find.answer` timer serialization, `ClipSync` main-thread decode, duplicate hub observers, standalone `LinkService` stop, and similar minor notes remain cleanup candidates outside the repair scope.

## Next action

- Pick deferred items one at a time, add focused tests, run daemon checks/full suite plus Android/native verification, update `docs/audit/round2/` and `docs/audit/verification.md`, and commit small batches. Do not push unless requested.
