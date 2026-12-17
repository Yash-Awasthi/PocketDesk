# Audit completion plan

Base: `4a00abf` (ahead of `origin/master` `76749ef`).

## Boundary
- `daemon/src/desktop/*`, `daemon/src/desktop_capture.js`, `daemon/src/desktop_video.js`, `daemon/src/desktop_audio.js` are approved only for the safe repair subset: **DM-03/04/05/06/07/17/18/22/23/24/29/31/32/49**.
- Still untouched pending explicit approval: **DM-30/52/53** and **DC-18**.
- No elevation, workaround, or existing feature removal; repairs only.

## Intentionally left out (do not change for now)
- **DM-30** — desktop dispose vs helper/overlay/gate acknowledgement timing.
- **DM-52** — `coverChoice` stale previous handle/hole (needs intended-behavior verification).
- **DM-53** — RedMode background sweep load/lifetime.
- **DC-18** — RedMode protected sweep retrying a dead helper.
These four stay clearly marked `open (needs approval)` in their audit docs and are excluded from the current repair scope.

## Batches
1. **Daemon media non-capture — completed**: adbmdns/tools/power/notifs/webcam/toast/ssh_vnc/ssh_bastion/advanced_ssh/phone_dav/clippy/diagnostic/approve-hook/agent_panel/linux_desktop fixed; DM-07 partial only for approval-gated capture/desktop_audio helpers.
2. **Daemon core/state/handlers — completed**: DC-09/DC-17, DH-01/DS-03, DS-01/19/22/25/27 fixed.
3. **Android core — completed**: AK-05/08/10/12/13/16 fixed.
4. **Android UI/native — completed**: AU-02/09/10/14/16 fixed.
5. **Verify and document — completed**: prior full checks pass; approved desktop repair subset validated with targeted tests and daemon checks. DM-30/52/53 and DC-18 intentionally remain open pending approval.
