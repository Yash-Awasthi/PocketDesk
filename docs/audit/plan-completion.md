# Audit completion plan

Base: `4a00abf` (ahead of `origin/master` `76749ef`).

## Boundary
- `daemon/src/desktop/*`, `daemon/src/desktop_capture.js`, `daemon/src/desktop_video.js`, `daemon/src/desktop_audio.js` stay untouched: items **DM-03/04/05/06/17/18/22/23/24/29/30/31/32/49/52/53** and **DC-18** wait for explicit approval.
- No elevation, workaround, or existing feature removal; repairs only.

## Batches
1. **Daemon media non-capture — completed**: adbmdns/tools/power/notifs/webcam/toast/ssh_vnc/ssh_bastion/advanced_ssh/phone_dav/clippy/diagnostic/approve-hook/agent_panel/linux_desktop fixed; DM-07 partial only for approval-gated capture/desktop_audio helpers.
2. **Daemon core/state/handlers — completed**: DC-09/DC-17, DH-01/DS-03, DS-01/19/22/25/27 fixed.
3. **Android core — completed**: AK-05/08/10/12/13/16 fixed.
4. **Android UI/native — completed**: AU-02/09/10/14/16 fixed.
5. **Verify and document — completed**: updated audit statuses; daemon checks/typecheck, Android compile/unit tests, native pad check, and full daemon test suite (205/205) pass. Only approval-gated desktop capture items remain open; changes uncommitted pending approval/commit request.
