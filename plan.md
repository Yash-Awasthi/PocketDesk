# Clippy follow-up plan — implemented

Status: **all follow-ups implemented and verified.**

Baseline: Clippy is bundled into PocketDesk and implemented in `1dcf102` (persisted enable/disable
toggle, caret-aware typed capture, delayed Ctrl+C clipboard capture, installer/uninstaller lifecycle,
web and Android toggle UI).

## 1. Dual endpoint ownership (user daemon + SYSTEM console daemon) — Done

Final behavior:
- One shared Windows data folder, `%ProgramData%\PocketDesk\clippy`, is used by elevated,
  console/SYSTEM and unelevated installs so every endpoint reads the same capture stream.
- Owner is Administrators. ACL: Administrators and SYSTEM full control, the current user SID
  Modify, no broad Users access. Reparse points in the parent folder and data folder are removed
  before creation.
- Legacy capture/history migrates from the old profile (`~/.pocketdesk/clippy`), console
  (`ProgramData/PocketDesk/console/clippy`) and LocalAppData locations when the shared folder has
  no captures yet.
- `ensureTask` reuses an existing `Clippy` task when its `--dir` matches the shared folder and its
  task exe path exists, even if that exe belongs to another installed PocketDesk copy; otherwise
  it rewrites the task. Installers register the task against the shared folder.

## 2. Forced daemon crash / kill leave-behind — Done

Final behavior:
- Supervised launchers (`PocketDeskLauncher.cs`, `PocketDeskConsole.cs`) stop Clippy
  (`schtasks /End /TN Clippy`, `taskkill /IM clippy.exe /F`) when the daemon child dies or changes
  session, before exiting or relaunching.
- The next daemon start reconciles the persisted toggle; graceful daemon shutdown still stops
  Clippy in `Clippy.dispose()`.

## 3. Uninstall data policy — Done

Final behavior:
- `uninstall.ps1` and `daemon/scripts/uninstall-service.ps1` always stop and remove the Clippy task
  and unconditionally delete Clippy capture/history folders: shared `ProgramData\PocketDesk\clippy`,
  user `.pocketdesk\clippy`, and the legacy console and LocalAppData locations.
- Other user settings and the console token remain governed by `-RemoveData` / `-Purge`.

## 4. Docs and legacy protocol cleanup — Done

Final behavior:
- `README.md` lists the current Clippy messages (`clippy_status`, `clippy_latest`, `clippy_start`,
  `clippy_stop`, `clippy_paste`) and documents `clippy_install` and `clippy_setdir` as legacy
  compatibility shims.
- `daemon/protocol-untested.txt` intentionally keeps `clippy_install` and `clippy_setdir`: both
  handlers remain in `remote.js`, and the protocol-contract test requires every untested handler to
  stay listed, one bare type per line.
- Stale audit links were fixed in `docs/audit/verification.md`.

## 5. Ctrl+C paste behavior — Done

Final behavior:
- Ctrl+C capture now auto-pastes. `clippy.onCopy` puts the captured body (`typed` when non-empty,
  otherwise `text`) on the PC clipboard and, when the clipboard write succeeds and control is
  allowed, sends Ctrl+V through `desktop.inputKey` to the active window.
- `clippy.exe` ignores injected keys, so the automatic Ctrl+V cannot feed back into the capture
  buffer. The `clippy_copy` broadcast and the dashboard/app Paste action remain.

## Verification

- Daemon full suite: **219 pass, 0 fail**.
- Clippy unit tests: **13/13**; installer unit tests: ALL PASS; Clippy watchdog static test: **11/11**.
- Real Windows foreground-textbox test confirmed the shared data path and auto-paste on capture.
- PowerShell parser checks pass; C# launcher/console compile checks pass; Android build/unit tests
  passed earlier.
