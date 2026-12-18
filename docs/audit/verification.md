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

The audit index and per-area working notes were removed after the pass; this file keeps the verification record. Current architecture, protocol and build notes are in `ARCHITECTURE.md`.

## Second-round repair pass

- Second-round working notes were removed; the outcome is recorded below.
- Repairs applied across daemon, Android, native vcam, and installer/launcher scripts; capture logic untouched; DM-30/52/53 and DC-18 still left out.
- Daemon `npm run check` and `npm run typecheck`: pass.
- Daemon full suite: **205 pass, 0 fail** — `.crush/shell-output/output-1340108545.log`.
- Targeted daemon regression set (auth, phone, desktop audio/input, approvals, diagnostic, doctor, git, logging, scheduler, stop, bastion, features, absorb): pass.
- Android `:app:compileDebugKotlin` and `:app:testDebugUnitTest`: BUILD SUCCESSFUL.
- Native `cargo check -p pocketdesk-pad -p pocketdesk-vcam`: pass.
- Remaining deferred round-2 items: R2-DC-12, R2-AK-10/11, R2-AU-04/10, R2-CC-07/08. R2-DC-12 and R2-CC-07 were fixed in the next pass; the rest are listed under "Not yet verified on hardware".

## Remaining plan pass

- Fixed and verified in this pass: **R2-DC-12** (rotated-token sockets receive no broadcasts) and **R2-CC-07** (vcam folder link check, Administrators/SYSTEM ACL, Users read/execute, stale versioned DLL cleanup).
- Code done, hardware check pending (not verified): **R2-AK-10**, **R2-AK-11**, **R2-AU-04**, **R2-AU-10**, **R2-CC-08**. Automated coverage: Android JVM transfer tests (off-main upload open/read, replacement, `ackEachChunk` gating, speaker reset and welcome re-send) and Unix installer static checks in `daemon/test/installer.unit.test.mjs`.
- Behavior restoration (A1-A3): startup RedMode is armed again, the original protected-window sweep is restored, and `kvm_in` has no platform restriction. Full-control capture, clipboard and clippy behavior is preserved.
- Daemon `npm run check` and `npm run typecheck`: pass.
- Daemon full suite: **205 pass, 0 fail** (two failures in a prior run were stale listeners/temp state from an interrupted duplicate run; clean rerun passed).
- Android `:app:assembleDebug` and `:app:testDebugUnitTest` (including `WsClientTransferTest`): BUILD SUCCESSFUL.
- Native `cargo test --release` (workspace): pass (14 passed, 5 GPU tests ignored as designed; `pocketdesk-vcam` and `pocketdesk-vcam-host` build and test).
- Shell checks: `bash -n` on `install.sh`, `uninstall.sh`, `pocketdesk.sh`, `daemon/scripts/unix/pocketdesk`; `--dir` with no value fails with a clear error.
- B2 elevated Windows check (run as Administrator on this Windows host, then cleaned up):
  1. Pre-created `C:\ProgramData\PocketDesk\vcam` and ran `pocketdesk-vcam-host.exe --register`.
  2. Confirmed folder owner `BUILTIN\Administrators`, ACL `BUILTIN\Users:(OI)(CI)(RX)`, `NT AUTHORITY\SYSTEM:(OI)(CI)(F)`, `BUILTIN\Administrators:(OI)(CI)(F)`, and a stale `pocketdesk_vcam-*.dll` removed.
  3. Repeated with a junction planted at the folder: the junction was removed and replaced by a real folder owned by Administrators.
  4. Re-ran `--register` with `pocketdesk_vcam.dll` held open without write sharing: succeeded through a versioned DLL; after unlocking, the next `--register` removed the old versioned copy.
  5. `--status` reported registered/unregistered; `--unregister` and cleanup left no PocketDesk ProgramData folder or registration keys.
  6. Camera app visual appearance (step 4 of the plan) was not checked in this non-interactive session; registration, ACL, junction and lock checks passed.

## Not yet verified on hardware

No Android device and no Unix machine were available. These by-hand checks remain pending (code is done; the non-device tests above pass):

- **R2-AK-10 (C1, upload IO):** Verify by hand with a large file and with a cloud-backed file.
- **R2-AK-11 (C2, bounded download queue):** Download a large file onto slow storage and watch memory; check cancel and error cases still end cleanly.
- **R2-AU-04 (C3, held input cleanup):** Hold a button, then background the app, switch screens and rotate the device; confirm nothing stays pressed on the PC.
- **R2-AU-10 (C4, PC speaker reconcile):** Turn the speaker on, switch PCs or reconnect, and confirm audio resumes or the switch turns off; test against a Mac that refuses.
- **R2-CC-08 (D1, Unix installer):** Install to the default path and to `--dir /opt/pocketdesk` on a Unix box.

## Final pass (4287d43)

- Daemon full suite 205/205 (one earlier `approvals.test.mjs` timeout; passes standalone and on rerun), Android `assembleDebug` + `testDebugUnitTest`, Rust `cargo build/test --release`, and `bash -n` on the four Unix scripts all pass.
- Planted-file vcam check (elevated): a file with its own `Users:(F)` ACL is reset to the inherited ACL; folder owner is Administrators.
- Still pending on hardware: R2-AK-10, R2-AK-11, R2-AU-04, R2-AU-10 (Android device), R2-CC-08 (Unix machine).

## Bundled Clippy (1dcf102, follow-ups complete)

- Clippy is bundled with PocketDesk, controlled by the persisted dashboard toggle, and writes to the shared Windows folder `%ProgramData%\PocketDesk\clippy` for elevated, SYSTEM console and unelevated installs. Owner is Administrators; ACL grants Administrators and SYSTEM full control and the current user SID Modify, with no broad Users access, and reparse points in the parent/data folder are removed. Legacy captures/history migrate from the old profile, console and LocalAppData folders when the shared folder has no captures yet.
- The `Clippy` task is reused when its `--dir` matches the shared folder and its task exe exists (even another installed PocketDesk copy), else rewritten. Ctrl+C capture puts the body on the PC clipboard and auto-pastes with Ctrl+V when the clipboard write succeeds and control is allowed; `clippy.exe` ignores injected keys. The `clippy_copy` broadcast and dashboard/app Paste action remain.
- Supervised launchers (`PocketDeskLauncher.cs`, `PocketDeskConsole.cs`) stop the Clippy task/process when the daemon child dies or changes session; the next daemon start reconciles the persisted toggle. Uninstallers always delete Clippy capture/history folders (shared ProgramData, user `.pocketdesk\clippy`, legacy console and LocalAppData) while other settings stay governed by `-RemoveData`/`-Purge`. `clippy_install` and `clippy_setdir` remain only as legacy compatibility shims.
- Verified: daemon full suite **219 pass, 0 fail**; Clippy unit tests 13/13; installer unit tests ALL PASS; Clippy watchdog static test 11/11; real Windows foreground-textbox test confirmed the shared data path and auto-paste on capture; PowerShell parser checks and C# launcher/console compile checks pass; Android build/unit tests passed earlier.
