# Daemon state/features audit

Scope: state/protocol/feature daemon files. IDs are stable for review.

## High severity

- **DS-01 - Policy kill switches miss handlers - `partial*`**
  - Files: `daemon/src/policy.js:195-216`, `handlers/remote.js:548-549`, `handlers/pc_pad.js:47-73`, `handlers/phone_adb.js:951,1096,1107,1134`
  - Problem: `CLIPBOARD` missed `clippy_latest`; `REMOTE_CONTROL` missed `pc_gamepad`; `PHONE_CONTROL` missed `adb_action`, `adb_push`, `adb_grant_app`, `adb_screenshot`, `adb_setup`, `adb_qr_stop`.
  - Status: all listed additions applied. Still decide whether `pc_audio`/`pc_media_watch` belong in `REMOTE_CONTROL`.

- **DS-02 - `fileOp` deletes/renames cwd on empty/root path - `fixed*`**
  - File: `daemon/src/fs_ops.js:136-153`
  - Problem: empty path or root became empty basename, target resolved to process cwd.
  - Status: empty raw, drive roots, empty basename rejected.

- **DS-03 - Attachment path traversal via `saveAttachments(chatId)` - `partial*`**
  - Files: `daemon/src/chat.js:53-68`, `handlers/agents.js:391-394`
  - Problem: `path.join(ATTACH_DIR, chatId)` escaped on `../`; handler did not verify chat exists.
  - Status: `saveAttachments` now computes resolved child and rejects non-direct children/empty ids. Remaining: chat existence validation decision for `prompt_enqueue` (test uses `c999`).

- **DS-04 - `@file` mentions read arbitrary PC files - `fixed*`**
  - Files: `daemon/src/mentions.js:29-66`, `handlers/files.js:222-229`
  - Problem: absolute/`..` escapes allowed arbitrary file read even while control paused.
  - Status: realpath checked against home, temp root, and chat base; size caps kept.

- **DS-05 - `chat.js` waiting/cancel concurrency bugs - `fixed*`**
  - Files: `daemon/src/chat.js:283, 304, 372-388, 410-427, 765-790`, `handlers/agents.js:217`
  - Problem: waiting state allowed second process; stale `onChunk`/`close` clobbered new turn; cancel waiting never reset state or cleared approval waiting.
  - Status: `isBusy` rejects running/waiting while still allowing the intended idle-handoff to a new turn before the old process closes; onChunk/stderr/close guarded by proc identity; cancel handles waiting and saves history/pushes state; error clears proc; handler rejects waiting too.

- **DS-06 - Freebuff unhandled spawn error / vault wipe on corrupt read - `fixed*`**
  - File: `daemon/src/freebuff_control.js:250-255, 314-330`
  - Problem: `spawn` no error listener; corrupt vault read returned `{}` and next write erased accounts.
  - Status: appOpen attaches error listener; `readVault` distinguishes missing file from corrupt/unreadable; writes use mode 0600.

- **DS-07 - Registry install spawn failure/installing race - `fixed*`**
  - File: `daemon/src/registry.js:211-232, 391-435`
  - Problem: no spawn error listener; detect reset installing false during install.
  - Status: error handler finishes promise/resets installing; detect preserves current installing flag; install clears before post-install detect.

- **DS-08 - Recorder stream/process errors crash daemon - `fixed*`**
  - File: `daemon/src/recorder.js:207-225`
  - Problem: write stream no error listener; ffmpeg stdin EPIPE.
  - Status: `proc.stdin.on("error")` and write stream `error` handler added.

- **DS-09 - Atomic rewrite widens secret file permissions - `fixed*`**
  - Files: `daemon/src/atomic_write.js:4-13`, `agent_panel.js:256-259`, `freebuff_control.js:240-243`
  - Problem: temp file default mode 0644 replaces existing 0600 files.
  - Status: atomic write preserves existing file mode when options.mode absent; freebuff writeJson explicitly 0600. Agent panel existing files now preserved; new secret file still default unless caller passes 0600.

## Medium severity

- **DS-10 - `forkChat` inherits live CLI session id - `fixed*`**
  - File: `daemon/src/chat.js:170-188`
  - Status: fork now resets `cliSession: null`, `turn: 0`.

- **DS-11 - Mentions `$` replacement, prefix collision, `~/` bug - `fixed*`**
  - File: `daemon/src/mentions.js:22-66`
  - Status: index-based splicing avoids `$` patterns/prefix corruptions; `~/`/`~\` handled before absolute check.

- **DS-12 - Accounts `writeSource` wipes settings on parse failure - `fixed*`**
  - File: `daemon/src/accounts.js:159-167`
  - Status: jsonKey path now rejects unreadable/non-object/invalid JSON instead of writing `{}`.

- **DS-13 - Session-store silently overwrites corrupt store - `fixed*`**
  - File: `daemon/src/session-store.js:11-24`
  - Status: validates shape and sets `loadFailed`; `save()` refuses to overwrite until load succeeds.

- **DS-14 - gitStatus mis-parses branches containing dots - `fixed*`**
  - File: `daemon/src/gitpanel.js:88-91`
  - Status: branch regex now accepts dots and lazy upstream split.

- **DS-15 - Prototype pollution in agent history replay - `fixed*`**
  - File: `daemon/src/agent_history.js:268-287`
  - Status: rejects `__proto__`, `constructor`, `prototype` path segments and non-object parents.

- **DS-16 - Unbounded maps keyed by phone ids - `fixed*`**
  - Files: `prompt_queue.js:5-16`, `agent_todos.js:5-20`, `stats_usage.js:5-34`
  - Problem: arbitrary string ids create permanent entries; no eviction.
  - Status: each map now caps total keys (500) and evicts oldest; queue/todo keys string-normalized. Existing 50/200 per-key caps retained.

- **DS-17 - StreamJsonParser totals become NaN on partial usage - `fixed*`**
  - File: `daemon/src/stream_json_parser.js:97-100`
  - Status: numeric fallback.

- **DS-18 - Scheduler persistence/one-shot gaps - `fixed*`**
  - File: `daemon/src/scheduler.js:19-33, 42-46, 87-109, 128-135`
  - Problem: unlimited in-memory jobs, save slices last 200, init drops unfired `once` jobs, resume overwrites once delay with interval.
  - Status: cap enforced at schedule time (drops done/oldest); unfired once jobs (runCount 0) retained; once delay stored and restored on resume.

- **DS-19 - Timeline shutdown/clear issues - `partial*`**
  - File: `daemon/src/timeline.js:34-44, 79-84`
  - Status: clear cancels pending timer; writes now atomic with 0600. Still open: flush pending debounce on process exit.

- **DS-20 - Plugin hooks incomplete - `fixed*`**
  - Files: `plugins.js:192-213`, `server.js:524`, `plugins/metrics-plugin.js:46-55`, `plugins/logger-plugin.js:21-24`
  - Status: server now uses returned modified msg; logger computes daily file per write; server now dispatches `onSessionCreated` and `onSessionExit` with `{id}` so metrics active_sessions decrements.

- **DS-21 - Stats CPU null and usage NaN - `fixed*`**
  - Files: `stats.js:17-26`, `stats_usage.js:23-29, 51, 75`
  - Status: stats_usage coercing finite numbers; stats caches last CPU percentage when delta is zero so back-to-back calls do not overwrite with null.

- **DS-22 - Slash `/status` counts and `/clear` persisted history - `open`**
  - Files: `slash-commands.js:17-22, 38-45`
  - Problem: session summary items lack state; `/clear` leaves chat-history file and does not notify sockets.
  - Fix: include state/status or use real fields; update/delete history and broadcast clear.

- **DS-23 - Cancelled/failed turns not persisted - `fixed*`**
  - File: `daemon/src/chat.js:765-790`
  - Status: `cancel()` calls `saveHistory(c)` after appending cancelled marker.

- **DS-24 - Tool-approval trust permanent/arbitrary session id - `fixed*`**
  - Files: `tool_approval.js:15, 50-68`, `handlers/system.js:61-64`
  - Problem: caller-controlled agentSession can pre-trust arbitrary session; trust never expires.
  - Status: approvals only trust `agentSession` when proposal detail has hook marker from real hook request; trust entries expire after 24h.

- **DS-25 - Recorder filename collisions / zip temp issues - `partial*`**
  - Files: `recorder.js:10, 181`, `file_extras.js:15-37`
  - Problem: same-second recording overwrites prior audit file; stale zips accumulate; leading-dash basename treated as option.
  - Status: recorder stamp now includes milliseconds and random suffix. Still open: file_extras zip temp cleanup/leading-dash option handling.

- **DS-26 - Sessions eviction/reaper gaps - `fixed*`**
  - File: `daemon/src/sessions.js:68-78, 109-114`
  - Problem: eviction lacks `gone` event; idle reaper lacks Windows tree kill/hangUpGroup.
  - Status: eviction emits `gone`; idle reaper now uses shared `kill()` tree-kill/hangUpGroup routine before marking gone.

- **DS-27 - Misc lower notes - `partial*`**
  - `plan_mode.approve` sets `c.planApproved` but nothing consults it (`open`).
  - `access.verifyPassword` malformed record guard (`fixed*`).
  - `approval_guard` depends on chat cancel fix (`fixed*` via DS-05).
