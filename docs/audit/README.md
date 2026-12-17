# Codebase audit working docs

Review these one item at a time. Each finding has an ID, severity, current status, location, problem, and minimal fix.

Status legend:

- `open`: not changed yet.
- `partial*`: some fix applied in the working tree, remainder open.
- `fixed*`: fix applied in the working tree, not committed and not re-tested since the audit edits.
- `wontfix` / `not-a-bug`: only after we decide together.

## Audit documents

| Doc | Area | Items |
| --- | --- | --- |
| [daemon-core.md](daemon-core.md) | daemon server, HTTP, config, CLI, iroh client/socket, TOTP, logging | DC-01..DC-17 |
| [daemon-handlers.md](daemon-handlers.md) | daemon handlers: agents, computers, remote, sources, phone/ADB, KVM, SSH, pc_pad | DH-01..DH-37 |
| [daemon-state.md](daemon-state.md) | daemon state/features: chat, policy, fs, mentions, freebuff, registry, recorder, sessions, plugins, etc. | DS-01..DS-27 |
| [daemon-media.md](daemon-media.md) | daemon media/desktop/phone-adb/ssh modules | DM-01..DM-53 |
| [app-core.md](app-core.md) | Android core Kotlin: link, protocol, files, sharing, peer, storage | AK-01..AK-18 |
| [app-ui.md](app-ui.md) | Android Compose UI and native pad helper | AU-01..AU-16 |

## Already applied in working tree (`fixed*` / `partial*`)

Working tree currently has daemon and Android fixes plus these audit docs. No commit yet.

- Daemon handlers: policy gaps, ADB filesystem root/traversal/read/list/upload bugs, view-only enforcement across remote/sources/phone/KVM, watcher cleanup races, computer link timeout/close handling, KVM apply sequencing, SSH user/profile validation, pc_pad spawn errors.
- Daemon state/core: fs/mentions/attachments security, chat concurrency/cancel/fork/history, scheduler/timeline/plugins/stats/session-store/freebuff/registry/recorder/sessions/maps, HTTP timing/static/TOTP/config/CLI/auth/logging fixes.
- Android: PcFilesProvider transfer/truncation/timeout, WsClient transfer failures/refusal cleanup/transport teardown, PhoneStorage root/overwrite/symlink guards, IrohLink finish/pump/path fixes, MainActivity foreground/token updates, ShareService keyframe, AacPlayer/H264Player recovery, FilesScreen refresh, ChatScreen detach, Desktop audio/focus/restart guards, RemoteScreen drag/voice, ConnectScreen edit preservation, SSH/Peer UI safety.
- Remaining open items are limited to the explicitly approval-gated desktop modules (`daemon/src/desktop/*`, `desktop_capture.js`, `desktop_video.js`, `desktop_audio.js`) plus the shared partial helper-listener item DM-07; all other audit items are marked fixed in their docs.

## Process

1. Pick one ID from the index/docs.
2. Read only that entry and the referenced code.
3. Agree on the fix or mark `wontfix` / `not-a-bug`.
4. Apply and verify that one item, update its status here and in its doc.
5. Move to the next item.
