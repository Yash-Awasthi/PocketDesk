# PocketDesk remaining work plan

Status: two audit rounds are repaired and committed locally (9 commits ahead of `origin/master`, nothing pushed). This file lists what is left, in the order to do it. Do all of it, then make one commit. The latest commit is reviewed afterwards and polished.

## Ground rules

- The product runs in full-control mode, always as SYSTEM. Nothing may restrict or remove a feature that worked before.
- Do not rename `redMode`. Do not change capture methodology (`daemon/src/desktop/*`) beyond what is written here.
- View-only gates stay, except where this plan says to revert one. They only affect sessions that chose view-only.
- `daemon/src/policy.js` additions stay. They only matter when an admin denies remote control or clipboard.
- Do not push.

## Phase A: restore behavior that drifted

### A1. RedMode on at startup

- Intent: RedMode is always armed at startup, as it was originally. The existing switch in `access.onRemoteChange` (`server.js`, around line 825) stays as is.
- File: `daemon/src/server.js`, around lines 784-789.
- Change: replace
  `desktop.redMode = config.remoteOn !== false && currentPolicy().AllowRemoteControl.allowed !== false;`
  `if (desktop.redMode) desktop.watchProtected(true);`
  with
  `desktop.redMode = true;`
  `if (currentPolicy().AllowRemoteControl.allowed !== false) desktop.watchProtected(true);`
- Keep the two comment lines above them unchanged.

### A2. Remove the added RedMode guards in capture

- Intent: keep the RedMode sweep exactly as it was.
- File: `daemon/src/desktop/capture.js`, in the protected-window sweep (around lines 3138, 3146, 3164, 3172, 3174).
- Change: delete the five added lines `if (!this.redMode) return;`. Leave the original `if (!this.redMode) {` at about line 3132 alone.

### A3. Remove the platform restriction on `kvm_in`

- Intent: any client that could send `kvm_in` before still can.
- File: `daemon/src/handlers/kvm.js`, in `kvm_in`.
- Change: delete the line `(ws._platform && ws._platform !== "pc")` from the condition. Keep `ws._viewOnly` in it.
- Leave `ws._platform` being set in `server.js` alone. It is harmless.

### A4. Check the Android view-only mode for conflicts

- Intent: confirm the app's own view-only mode works with the daemon's new gates.
- Do: search `app/app/src` for `viewOnly`. For each place the app sends `viewOnly`, confirm the daemon handler it reaches either accepts it or returns a "view only" error that the app displays. Fix any mismatch in the app, not by loosening the daemon.
- Also confirm a full-control session is never blocked. Review each `canControl` gate in `daemon/src/handlers/` with that in mind.

### A5. Housekeeping

- Delete `a.test.mjs` in the repo root.

## Phase B: security items

### B1. R2-DC-12: sockets holding a rotated token keep receiving broadcasts

- Intent: right after the token is rotated, an old master-token socket receives nothing more. It is still closed at its next message, as today.
- File: `daemon/src/server.js`, the `broadcast` function (around line 631) and the `send` function (around line 752).
- Change: before writing to a socket, skip it if `stale(ws)` is true. The `stale` function (around line 690) already exists. Do not close the socket and do not touch `rotateToken`.
- Test: in `daemon/test/`, add a case: authenticate a master-token socket, rotate the token, broadcast a message, and assert the old socket got nothing. Add a case that a freshly authenticated socket still receives it.
- Risk: a socket for a synthetic client with `_authVersion === undefined` must still receive messages. `stale()` already returns false for those.

### B2. R2-CC-07: camera DLL folder can be pre-created by a normal user

- Intent: only Administrators and SYSTEM can change the folder. Normal users can read and execute the DLL.
- File: `native/vcam-host/src/win.rs`, function `register` (around lines 95-107).
- Reference: `daemon/scripts/install-service.ps1`, around lines 108-120. Use the same `icacls` commands.
- Change, in order, before copying the DLL:
  1. If the folder is a reparse point (link), remove it.
  2. Create the folder.
  3. Take ownership: `icacls <dir> /setowner "*S-1-5-32-544" /T /C /Q`.
  4. Set permissions: `icacls <dir> /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "*S-1-5-18:(OI)(CI)F" /grant:r "*S-1-5-32-545:(OI)(CI)RX" /Q`.
  5. Copy the DLL as the code already does.
  6. Delete old `pocketdesk_vcam-*.dll` copies. Ignore every error here, because a running camera app locks the file.
- Must not break: Users keep read and execute. If that is lost, no app can load the camera.
- Test (run by hand as admin on Windows):
  1. As a normal user, create `C:\ProgramData\PocketDesk\vcam`.
  2. Run `--register` as admin and confirm the folder is now owned by Administrators.
  3. As the normal user, confirm you can read the DLL and cannot overwrite or delete it.
  4. Open the Windows Camera app and confirm the PocketDesk camera appears.
  5. Run `--register` again with the camera app open and confirm it still succeeds.

## Phase C: Android

### C1. R2-AK-10: uploads read the source file on the main thread

- File: `app/app/src/main/java/com/yasha/pocketdesk/WsClient.kt`, the upload code (around lines 958-1100: `uploadFile`, `Transfer.Upload`, `sendNext`, `resume`).
- Intent: slow providers (cloud, SAF) must not freeze the UI.
- Change: do `openSource()`, seek and `stream.read(192 KB)` on `Dispatchers.IO`. Post the chunk and the send-or-stop decision back to the main thread. The `transfers` table stays owned by the main thread only.
- Must not break: offsets, acks, resume after reconnect and the "replaced" behavior added in this branch.
- Test: add a unit test for a slow source if the existing test setup allows. Verify by hand with a large file and with a cloud-backed file.

### C2. R2-AK-11: the PC-files download queue is unbounded

- File: `app/app/src/main/java/com/yasha/pocketdesk/PcFilesProvider.kt`, around lines 134-149.
- Intent: a fast PC cannot make the phone run out of memory.
- Change: bound the number of chunks in flight. Request the next chunk only after the writer thread has consumed the previous one. Never block the main thread.
- Test: download a large file onto slow storage and watch memory. Check cancel and error cases still end cleanly.

### C3. R2-AU-04: a cancelled gesture can leave a button, key or stick held

- Files: `ui/RemoteScreen.kt` (around 126-138), `ui/GamepadScreen.kt` (around 79-93, 152-158, 190-214), `ui/DesktopScreen.kt` (around 409-415, 438-443, 601-610).
- Intent: leaving the screen or restarting a gesture always releases what was held.
- Change: put the release call in a `try/finally` in each gesture loop. Add a lifecycle cleanup (`DisposableEffect` or an on-stop hook) that releases everything held.
- Must not break: drag, swipe and hold behavior.
- Test by hand: hold a button, then background the app, switch screens and rotate the device. Confirm nothing stays pressed on the PC.

### C4. R2-AU-10: PC speaker state is not reconciled on reconnect

- Files: `ui/DeckScreen.kt` (around 99, 158-191), `WsClient.kt` (around 215, 637, 1155-1184), `daemon/src/handlers/remote.js` (around 393-415).
- Intent: the speaker switch always matches what the daemon is doing.
- Change:
  1. Re-send `pc_audio` on welcome when the speaker is enabled.
  2. Handle a `pc_audio` reply with `ok: false` in `WsClient`.
  3. Reset the speaker state on disconnect or refusal.
- Note: `desktop_start` in `remote.js` removes the socket from `audioListeners`. Check that this does not drop a PC audio subscription for a client with `_pcAudio` set, and fix it if it does.
- Test by hand: turn the speaker on, switch PCs or reconnect, and confirm audio resumes or the switch turns off. Test against a Mac that refuses.

## Phase D: installer

### D1. R2-CC-08: the Unix installer's custom path is inconsistent

- Files: `install.sh` (around 19-30, 95, 136, 146-147, 158-190), `daemon/scripts/unix/pocketdesk` (around 8-16), the service and plist templates, and the uninstall script.
- Intent: one home directory variable and path, used everywhere.
- Change:
  1. Choose one variable name. Use `RH_HOME` if the daemon already reads it.
  2. Make `install.sh`, the service and plist templates, the CLI wrapper and uninstall all read it and write it the same way.
  3. Reject a `--dir` with no value with a clear error message (it currently trips `set -u`).
- Must not break: existing installs with no `--dir`.
- Test: add a static check for the installer scripts. Install to the default path and to `--dir /opt/pocketdesk` on a Unix box.

## Phase E: finish

1. Run the full daemon suite, lint and format check, then the Android build and unit tests, then the Rust checks.
2. Do the by-hand tests listed for B2, C1, C2, C3 and C4.
3. Update `docs/audit/round2/README.md` and `docs/audit/verification.md`: move the items done here from "still open" to "fixed", and note that A1 to A3 restored behavior.
4. Make one commit for all of it. Do not push.
5. Hand over the commit for review and polish.

## Verification deferred

No Android device and no Unix machine are available now. For C1, C2, C3, C4 and D1:

- Write the code and the automated tests that run without a device: Android JVM unit tests (`./gradlew testDebugUnitTest`) and the static installer checks in `daemon/test`.
- Skip the by-hand device and Unix steps. List each one in `docs/audit/verification.md` under "Not yet verified on hardware", with the exact steps from this plan.
- Mark these five items "code done, hardware check pending" in `docs/audit/round2/README.md`. Do not mark them verified.
- B2 still needs the elevated Windows check, since a Windows machine is available.

## Still open and needing separate approval

- DM-30, DM-52, DM-53 and DC-18. They touch capture and RedMode and stay untouched.
