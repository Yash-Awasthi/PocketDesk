# Repair verification notes

Base commit: `2adde14`; approved desktop repair commits: `f099a4e`, `f7eb923`, `f54ab66`.

## Scope checks

- No files deleted: `git diff --diff-filter=D --name-only` is empty.
- Approved desktop repairs only: DM-03/04/05/06/07/17/18/22/23/24/29/31/32/49 on `desktop/capture.js`, `desktop/input.js`, `desktop/input_hid.js`, `desktop_video.js`, and `desktop_audio.js`.
- Deliberately untouched per instruction: DM-30, DM-52, DM-53, and DC-18.
- No existing handler/feature removed: modified code adds lifecycle guards, error listeners, cleanup, and bounded retries; existing capture/input/audio paths remain.
- Elevation and launch/service logic preserved: uninstall launch keeps the detached PowerShell elevation path; RedMode remains enabled by default (`config.redMode = true`) and startup guard matches `remoteOn` plus policy.
- False-positive correction: treating any live `c.proc` as busy broke intended idle chat handoff; guards use `running`/`waiting` states plus proc identity for stale output.
- Test harness cleanup: temp `RH_HOME` directories are removed at teardown so persistent host keys do not leak into repeat runs.

## Verification run

- Daemon `npm run check` (eslint, prettier, UI tokens): pass.
- Daemon `npm run typecheck`: pass with existing allowlist.
- Daemon targeted desktop/audio/input/codec tests: pass.
- Daemon full suite: 205 pass, 0 fail.
  - Raw log: `.crush/shell-output/output-819085109.log`
- Android `:app:compileDebugKotlin` and `:app:testDebugUnitTest`: BUILD SUCCESSFUL.
- Native pad `cargo check -p pocketdesk-pad`: pass.

## Audit docs

All finding statuses and remaining approval-gated items are tracked in `docs/audit/README.md` and the per-area docs in this folder.

## Second-round repair pass

- Second-round findings and statuses: `docs/audit/round2/README.md` and area notes.
- Repairs applied across daemon, Android, native vcam, and installer/launcher scripts; capture logic untouched; DM-30/52/53 and DC-18 still left out.
- Daemon `npm run check` and `npm run typecheck`: pass.
- Daemon full suite: **205 pass, 0 fail** — `.crush/shell-output/output-1340108545.log`.
- Targeted daemon regression set (auth, phone, desktop audio/input, approvals, diagnostic, doctor, git, logging, scheduler, stop, bastion, features, absorb): pass.
- Android `:app:compileDebugKotlin` and `:app:testDebugUnitTest`: BUILD SUCCESSFUL.
- Native `cargo check -p pocketdesk-pad -p pocketdesk-vcam`: pass.
- Remaining deferred round-2 items: R2-DC-12, R2-AK-10/11, R2-AU-04/10, R2-CC-07/08 (see `round2/README.md`).
