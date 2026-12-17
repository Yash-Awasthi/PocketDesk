# Clippy follow-up plan

Baseline: Clippy is bundled into PocketDesk and implemented in `1dcf102` (persisted enable/disable
toggle, fixed `<configDir>/clippy` data folder, caret-aware typed capture, delayed Ctrl+C clipboard
capture, installer/uninstaller lifecycle, web and Android toggle UI). The items below are the
remaining non-test follow-ups/decisions; there is no blocker for a normal single-endpoint install.

## 1. Dual endpoint ownership (user daemon + SYSTEM console daemon)

Problem: both endpoints share one Windows scheduled task named `Clippy`, but each registered task
uses its own bundled exe and data folder (`~/.pocketdesk/clippy` vs `ProgramData/PocketDesk/console/clippy`).
Toggling from one dashboard can rewrite the task path out from under the other dashboard.

Plan:
- Pick one machine-wide owner for the recorder task and data folder when console mode is present.
- Options: always prefer the protected console exe/data, or introduce one shared
  `%ProgramData%\PocketDesk\clippy` data folder with ACLs for daemon read and task write.
- Make install, `-Console`, daemon `ensureTask`, and both dashboards agree on that single target.
- Acceptance: with both endpoints installed, toggling from either dashboard produces one stable task,
  one live capture stream, and both status views show the same running/capture state.

## 2. Forced daemon crash / kill leave-behind

Problem: graceful daemon shutdown stops `clippy.exe` (process exit handler), and the next daemon
start reconciles the persisted toggle, but a forced kill/crash leaves the elevated keyboard hook
running until that next start.

Plan:
- Decide whether that short-lived orphan is acceptable.
- If not, add a lightweight watchdog/liveness check in the recorder or daemon supervisor so it exits
  when its owning PocketDesk daemon disappears; keep normal toggle/config reconciliation behavior.
- Acceptance: kill the daemon process while Clippy is on, confirm the recorder exits or is restarted
  exactly once according to the persisted enabled state.

## 3. Uninstall data policy

Current behavior: uninstall always stops the recorder and deletes the task/exe, but capture/history
files (`clippy_capture.json` and `clippy_history.json`) are removed only with `-RemoveData` (root
uninstaller) or `-Purge` (service uninstaller), matching the existing user-data choice.

Decision needed:
- If "uninstall fully" means Clippy captures/history must also always be deleted, remove the Clippy
  data folders unconditionally in `uninstall.ps1` and `daemon/scripts/uninstall-service.ps1`.
- Otherwise document that captures follow the existing keep/delete-data choice.

## 4. Docs and legacy protocol cleanup

- `README.md` still lists `clippy_setdir` in the protocol surface; the handler now only rejects it
  because the folder is managed by PocketDesk.
- `daemon/protocol-untested.txt` still lists `clippy_install` and `clippy_setdir`.
- Decide whether to keep the compatibility shims (`clippy_install` ensures the task; `clippy_setdir`
  returns a fixed-path error) for older clients or remove them in a later protocol cleanup.

## 5. Confirm Ctrl+C paste behavior

Current behavior:
- Ctrl+C in the foreground app captures the window title, typed buffer, and delayed clipboard text,
  then puts the captured body (`typed` when non-empty, otherwise `text`) onto the PC clipboard for
  Ctrl+V. The dashboard/app Paste action puts a capture on the clipboard and sends Ctrl+V when asked.
- Ctrl+C itself does not synthesize an immediate Ctrl+V.

Decision needed:
- If automatic Ctrl+V immediately after Ctrl+C is desired, add it explicitly; otherwise keep the
  current "capture -> clipboard, Paste action sends Ctrl+V" behavior documented in the product intent.
