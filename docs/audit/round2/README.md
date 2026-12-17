# Second-round codebase audit notes

Scope: full repository (`daemon/`, `app/`, `native/`, scripts/tests) after the first audit (`docs/audit/*.md`).

Status: initial investigation complete across all six areas; findings are candidates for triage, no fixes applied.

## Cross-area high-priority candidates
- **R2-DC-01 / R2-DC-02 / R2-DC-03** — chat stdin EPIPE crash, caller-cwd mention read bypass, forged hook proposal trust.
- **R2-AK-01 / R2-AK-02** — Iroh lease leak on close, screen-share resize missing keyframe.
- **R2-AU-01** — ConnectScreen state lost when status leaves Disconnected (quick action/trust prompt).
- **R2-DM-01 / R2-DM-02** — VNC unshift byte loss and OpenSSL 3 DES auth failure.
- **R2-DH-01 / R2-DH-02 / R2-DH-03** — phone_req/phone storage/ADB view-only and policy gaps; phone clipboard policy gap.
- **R2-CC-01 / R2-CC-02 / R2-CC-07** — Android SAF display-name traversal, phone hub policy/view-only gaps, vcam ProgramData DLL hardening.
- Cross-area duplicates: Iroh lease (`R2-AK-01`/`R2-CC-03`), transfer table collision (`R2-AK-07`/`R2-AU-07`/`R2-CC-10`), RH_HOME relocation (`R2-DC-10`/`R2-DH-11`/`R2-CC-04`), token persistence (`R2-DC-09`/`R2-CC-12`), hook-trust (`R2-DC-03`/`R2-DH-06`).

## Repair pass status
- **Fixed and verified:** R2-DC-01..12, R2-DH-01..12, R2-DM-01..12, R2-AK-01..09, R2-AK-12, R2-AU-01..03, R2-AU-05..09, R2-AU-11, R2-AU-12, R2-CC-01..07, R2-CC-09..12.
- **Code done, hardware check pending (not verified):** R2-AK-10, R2-AK-11, R2-AU-04, R2-AU-10, R2-CC-08. Implementation and non-device tests are complete; device and Unix checks are listed under "Not yet verified on hardware" in `docs/audit/verification.md`.
- **Behavior restored:** A1-A3 restored startup RedMode, the unguarded protected-window sweep, and platform-agnostic `kvm_in`; full-control capture, clipboard, and clippy behavior is unchanged.
- **Left out by instruction:** DM-30, DM-52, DM-53, DC-18. Capture logic (`desktop/capture.js` etc.) kept unchanged in this pass.

Rules:
- No code changes during investigation.
- Treat `docs/audit/` first-round items as context; do not re-report them unless a regression or incomplete fix is confirmed.
- Keep elevation/workaround/methodology behavior as-is; report risks instead of removing it.
- Leave DM-30, DM-52, DM-53, and DC-18 untouched for now; note only if related new evidence appears.
- Every finding should identify severity, exact file/line, a concrete trigger/failure, and a minimal repair idea.

## Area notes
- [x] Daemon core/state — `daemon-core.md` (12 candidate findings; high items spot-checked)
- [x] Daemon handlers/http/CLI — `handlers.md` (12 candidates)
- [x] Daemon media/phone-adb/ssh — `daemon-media.md` (12 candidates)
- [x] Android core/hub — `app-core.md` (12 candidates; high items spot-checked)
- [x] Android UI/native — `app-ui.md` (12 candidates; high items spot-checked)
- [x] Cross-cutting/tests/scripts — `crosscut.md` (12 candidates; overlaps cross-referenced)
