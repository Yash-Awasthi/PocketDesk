# Clippy as an inherent PocketDesk component — plan

Status: implemented and verified (bundled recorder task registration, persisted dashboard toggle, fixed
PocketDesk-owned data folder, caret-aware typed capture, delayed Ctrl+C clipboard capture, dashboard and
Android toggle UI, installer/uninstaller cleanup; daemon suite 212 pass, Android debug/unit tests pass,
SYSTEM install/start/stop and Ctrl+C clipboard delivery checked on Windows).

## Product intent

- Clippy is part of PocketDesk on Windows: installed with PocketDesk and removed by its uninstaller.
  No separate "Install clippy" / "Uninstall clippy" module or button in the product UI.
- The PC dashboard (and the phone's desktop menu) exposes one enable/disable toggle:
  - on: ensure the internal task is current, start the recorder, persist `clippyEnabled: true`;
  - off: stop the recorder, persist `clippyEnabled: false`.
- Default is off. Daemon startup and reconnect reconcile the persisted setting with the recorder
  (start when enabled, stop when disabled). Daemon shutdown stops the recorder; the next start
  restores it when enabled.
- One deterministic data directory, derived from PocketDesk's own home (`configDir`, i.e. `RH_HOME`
  or `~/.pocketdesk`; console/SYSTEM installs use `<console home>/clippy`). No manual path picker,
  no `clippy_dir.txt` source of truth, no `%LOCALAPPDATA%` fallback. Installers create the folder
  and ACLs; the task receives `--dir <dir>`.

## Recorder intent (must work end to end)

- Typing is recorded into a caret-aware buffer: characters insert at the cursor; Backspace removes
  before it; Delete removes at it; Left/Right move the cursor; Home/End jump; Enter/Tab insert
  newline/tab; Caps Lock, Shift and AltGr layout mapping are respected. Shift-selection is not
  required; single-cursor navigation is.
- When Ctrl+C is hit, the recorder captures the foreground window title, timestamp, the typed
  buffer up to that point (cleared afterwards), and — after the foreground app has handled its own
  Ctrl+C — the system clipboard text. The snapshot is written atomically to
  `clippy_capture.json` and appended to `clippy_history.json`.
- The daemon puts the captured body (`typed` when non-empty, otherwise `text`) onto the PC
  clipboard so Ctrl+V pastes it anywhere, and broadcasts `clippy_copy` to control-capable viewers.
  The dashboard/app "Paste" action puts the chosen capture on the PC clipboard and, when requested,
  sends Ctrl+V to the active window. Ctrl+C still passes through to the foreground app.
- Existing recorder controls stay: Ctrl+Shift+Q stops recording, Ctrl+Shift+X clears the buffer,
  injected keys are ignored so PocketDesk's own paste is not recorded, and existing captures can be
  read and pasted by timestamp.

## Implementation steps

1. **Plan/contract and config**: this file; add persisted `clippyEnabled` (default false) to
   `config.js`.
2. **Recorder (`daemon/clippy/clippy.cs`)**: caret-aware editing for typing, Backspace, Delete,
   Left/Right, Home/End; keep delayed clipboard capture and all existing commands; rebuild
   `clippy.exe`.
3. **Bridge (`daemon/src/clippy.js`)**:
   - single canonical `dir` passed from server (`<configDir>/clippy`), remove manual setDir/legacy
     path lookups; migrate old capture/history files into the canonical folder when possible;
   - `setEnabled` persists through callback, `syncOnStartup`, `status` returns
     `running/enabled/dir/history`, internal `ensureTask`/`removeTask`, stop on dispose;
   - keep `clippy_install` as compatibility ensure and `clippy_setdir` as a clear fixed-path error.
4. **Server/handlers (`server.js`, `handlers/remote.js`, `policy.js`)**: wire config, startup
   reconciliation, toggle handlers using start/stop semantics, keep view-only and policy gates.
5. **Windows install/uninstall (`install.ps1`, `daemon/scripts/install-service.ps1`,
   `uninstall.ps1`, `daemon/scripts/uninstall-service.ps1`)**: register/refresh the internal Clippy
   task with the bundled exe and canonical data dir during install; stop/delete the task/process
   and clean legacy and canonical data during uninstall (respecting the existing data-removal
   choice).
6. **PC dashboard + Android UI (`public/ui/pages.js`, `public/ui/extras.js`,
   `DesktopScreen.kt`, `Protocol.kt`, `WsClient.kt`)**: single on/off toggle, status indicator, no
   install button, no manual path field; keep capture list and copy/paste actions.
7. **Tests and verification**:
   - unit tests for deterministic path, enabled persistence/startup sync, no old replay, task
     matching, caret editing (via reflection/harness where possible), migration;
   - static installer checks for bundled task registration and uninstall cleanup;
   - full daemon suite, daemon check/typecheck, Android build/unit tests, Rust checks;
   - real Windows/elevated checks: bundled install registers task; toggle on/off works without a
     separate install step; Ctrl+C capture/paste; typed editing; SYSTEM console install; uninstall
     removes task, process and data.
