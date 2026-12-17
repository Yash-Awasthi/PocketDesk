# Round 2 — Daemon core/state notes

Scope: daemon core/state modules. Read-only review; findings are candidates until triaged.

## Candidate findings

### R2-DC-01 — Chat CLI stdin `EPIPE` can crash daemon
- Severity: high
- Files: `daemon/src/chat.js:376-393`
- Trigger: CLI exits early (bad cwd/flags/auth/crash) while `runTurn` writes/ends `proc.stdin`; no stdin `error` listener exists.
- Impact: uncaught `EPIPE`; uncaught exceptions are fatal in the daemon.
- Minimal repair: attach `proc.stdin.on("error", () => {})` immediately after spawn, before writing/ending.
- Spot check: confirmed no stdin error listener in `runTurn`.

### R2-DC-02 — Mention expansion trusts caller-supplied `cwd` root
- Severity: high
- Files: `daemon/src/mentions.js:40-44`, `daemon/src/handlers/files.js:224`, `daemon/src/server.js:98`
- Trigger: `@file` mention request includes arbitrary `cwd` (for example `/etc` or `C:\Windows`); `expand` adds `real(base)` to allowed roots, and `mention` is pause-allowed.
- Impact: arbitrary file-read confinement bypass while control is paused/view-only.
- Minimal repair: validate/ignore caller `cwd`; allow only home/tmp plus a server-validated chat directory.
- Status: candidate; confirm handler field path and existing tests.

### R2-DC-03 — Client can forge hook provenance and auto-trust arbitrary agent session
- Severity: high
- Files: `daemon/src/tool_approval.js:51-54,67-73`, `daemon/src/handlers/system.js:50-63`
- Trigger: authenticated client sends `propose` with `detail:{hook:true, agentSession:"X"}`, then `approve {all:true}`; `approve` trusts `X` for 24h.
- Impact: later real hook requests from that session auto-allow without phone confirmation.
- Minimal repair: track server-side hook origin on the proposal, never trust client-supplied `detail.hook`.
- Status: candidate; verify proposal creation path from `tool_approval.request`.

### R2-DC-04 — Corrupt `agent-info.json` primitive crashes chat handler
- Severity: medium
- Files: `daemon/src/chat.js:216-227,247-258`
- Trigger: `agent-info.json` contains `null`/primitive/array; `infoFor` returns it and `agentInfo[harnessId]` or assignment throws.
- Impact: uncaught exception from child stdout callback.
- Minimal repair: validate parsed value is a plain object and fall back to `{}`.
- Status: confirmed shape check absent.

### R2-DC-05 — Corrupt accounts vault treated as empty and overwritten
- Severity: medium
- Files: `daemon/src/accounts.js:208,242-245,267-270`
- Trigger: malformed/unreadable `accounts/<agent>.json`; `loadVault` returns `{}`, next save/forget rewrites only current data.
- Impact: saved agent logins lost.
- Minimal repair: distinguish `ENOENT` from parse/read errors; refuse mutation on corrupt vault.
- Status: candidate; verify `readJson` behavior.

### R2-DC-06 — Corrupt Freebuff `state.json` overwritten with empty state
- Severity: medium
- Files: `daemon/src/freebuff_control.js:234-240,292-305`
- Trigger: corrupt/partial `state.json` read as `{}` by `withAppClosed`, then rewritten with only `authSessions`.
- Impact: loses unrelated Freebuff state on account switch/logout.
- Minimal repair: treat missing file differently from parse failure; abort edit on unreadable existing file.
- Status: candidate.

### R2-DC-07 — Busy chat drops scheduled prompts while marking job done
- Severity: medium
- Files: `daemon/src/scheduler.js:59-83`, `daemon/src/server.js:1225-1229`
- Trigger: schedule fires while target chat is `running`/`waiting`; `sendUserMessage` returns false and is ignored; `once`/maxRuns job is marked done and removed.
- Impact: silent loss of scheduled prompts.
- Minimal repair: inspect send result and defer/requeue or broadcast a failure; roll back counters/done for one-shot jobs.
- Status: confirmed server callback ignores return value.

### R2-DC-08 — `git_status`/`git_diff` allowed while paused with caller cwd
- Severity: medium
- Files: `daemon/src/gitpanel.js:85-86,107-109`, `daemon/src/handlers/files.js:81-91`, `daemon/src/server.js:94-97`
- Trigger: pause control, request git status/diff on a caller-supplied repo path; git may invoke repo-configured `core.fsmonitor` / `diff.*.textconv` helpers.
- Impact: command execution path while view-only.
- Minimal repair: restrict git cwd to known session/repo roots and disable ext diff/textconv/fsmonitor, or gate git reads during pause.
- Status: candidate; confirm helper args and pause allowlist.

### R2-DC-09 — Generated token can still be unpersisted when only one env var is set
- Severity: low/medium
- Files: `daemon/src/config.js:52-55,112`
- Trigger: `RH_PORT` set without `RH_TOKEN`, existing config missing `token`; `envDriven` false but save condition checks each env var individually and skips save.
- Impact: generated token changes each restart and breaks paired devices.
- Minimal repair: gate save on the same `envDriven` predicate, not individual env vars.
- Status: confirmed condition mismatch.

### R2-DC-10 — Remaining profile data still resolves against real home
- Severity: low/medium
- Files: `daemon/src/chat.js:22-23,44`, `scheduler.js:9-10`, `session-store.js:6-7`, `freebuff_control.js:232`, `registry.js:12-14`, `doctor.js:49`
- Trigger: `RH_HOME`/absolute `POCKETDESK_DATA` relocation; those modules still use `os.homedir()`/`USERPROFILE`.
- Impact: tests/relocated profiles read/write real `~/.pocketdesk` state; incomplete DC-09 fix.
- Minimal repair: shared profile-root helper honoring `RH_HOME` and absolute `POCKETDESK_DATA`.
- Status: candidate; verify each path.

### R2-DC-11 — `desktop_nav` missing from policy remote-control set
- Severity: low
- Files: `daemon/src/policy.js:195-204`, `daemon/src/handlers/sources.js:13-26,110-116`
- Trigger: an attached remote source receives `desktop_nav` while `AllowRemoteControl=0`.
- Impact: navigation input bypasses policy kill switch.
- Minimal repair: add `desktop_nav` to `REMOTE_CONTROL` and guard test.
- Status: confirmed missing from set.

### R2-DC-12 — Rotated master-token sockets keep receiving broadcasts
- Severity: low/medium
- Files: `daemon/src/server.js:724-731,602,690-695,631-633`
- Trigger: console pairing/device rotation bumps `tokenVersion`, but existing `_authMaster` sockets are only checked on their next message; broadcasts/subscriptions continue.
- Impact: old master-token connection remains a passive listener after rotation/revocation.
- Minimal repair: close old master-auth sockets on rotation (excluding pairing socket) or revalidate version before broadcast/send.
- Status: candidate; verify all rotation call sites.

## Checked without additional high-confidence findings
- Auth handshake/pipelining, token/password/TOTP byte-length checks, pairing budget, loopback/origin guards.
- Access hashing/TOTP replay/recovery, devices token hashing/revocation, atomic write/stream parser/stats caps/timeline/recorder/session-store/fs_ops/sessions/plugins.
