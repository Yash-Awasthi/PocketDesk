# Android UI and native audit

Scope: `app/app/src/main/java/com/yasha/pocketdesk/ui` and `native/pad/src/main.rs`. IDs are stable for review. No fixes applied yet.

## High-confidence findings

- **AU-01 - PC audio dies permanently if silent first 5 seconds / invalid frame - `fixed*`**
  - File: `ui/AacPlayer.kt:34-38`
  - Problem: poll timeout and bad ADTS/codec creation return and end decode thread forever.
  - Fix applied: decode loop retries polling/ADTS/codec/audio-track creation; transient errors rebuild after pause.
- **AU-02 - Desktop audio cleanup destroys Deck PC-sound player - `partial*`**
  - Files: `ui/DesktopScreen.kt:139-142`, `ui/DeckScreen.kt:158-175`
  - Problem: shared `ws.audioSink` cleared unconditionally on dispose; desktop_stop removes audio listener while PcSpeaker stays on.
  - Status: Desktop stores its own sink and only clears `ws.audioSink` when identity matches. Still open: PcSpeaker re-register after desktop_stop / single audio owner.
- **AU-03 - Files list stale closure never refreshes correctly - `fixed*`**
  - File: `ui/FilesScreen.kt:93, 112-124`
  - Problem: refresh closes over composition-time listing/hidden; re-browses old folder or none.
  - Fix applied: refresh reads current `ws.dirListing?.path` and hidden state at call time.
- **AU-04 - Chat sessions attached but never detached - `fixed*`**
  - File: `ui/ChatScreen.kt:230-234`
  - Problem: reattached after reconnect and daemon keeps streaming closed chats.
  - Fix applied: DisposableEffect attaches and detaches chat with viewingChat cleanup.
- **AU-05 - H264 decoder creation failure silently freezes stream - `fixed*`**
  - File: `ui/H264Player.kt:51, 39-41`
  - Problem: createDecoder failure returns with `needConfig` true, lost() suppressed, no restart.
  - Fix applied: creation failure goes through lost/failure backoff/rebuild path.
- **AU-06 - Touchpad hold-then-drag misses fast first movement - `fixed*`**
  - File: `ui/RemoteScreen.kt:121-129`
  - Problem: travels added before `<12f` check; fast first move never latches drag and release does nothing.
  - Fix applied: capture `wasStill` before adding delta.
- **AU-07 - Voice typing crashes without speech recognizer - `fixed*`**
  - File: `ui/RemoteScreen.kt:181-185`
  - Problem: unguarded intent launch throws ActivityNotFoundException.
  - Fix applied: launch wrapped in runCatching.
- **AU-08 - Editing PC drops Wake-on-LAN and keeps stale pin/fallback - `fixed*`**
  - File: `ui/ConnectScreen.kt:492`
  - Problem: new ServerEntry omits `wake`; pin/fallback kept after URL host change.
  - Fix applied: preserves wake; pin/fallback kept only when URL unchanged.
- **AU-09 - Confined fold layout ignores usable width - `open`**
  - Files: `ui/Layout.kt:55-57, 193-197`, `ui/DesktopScreen.kt:726`, `ui/SessionsScreen.kt:148`
  - Problem: fillMaxSize with start padding spans hinge/right unusable area.
  - Fix: constrain width to `start + width/listWidth` (as TerminalFrame does).
- **AU-10 - Freebuff config/skill responses uncorrelated - `open`**
  - File: `ui/FreebuffScreen.kt:43-55, 103, 136-166`
  - Problem: overlapping requests can apply A's content to B's editor and save corrupt patch.
  - Fix: tag responses with name/id and ignore stale ones.
- **AU-11 - Hardware keyboard focus lost after closing on-screen keyboard - `fixed*`**
  - Files: `ui/DesktopScreen.kt:259, 745`, `ui/DesktopKeyboard.kt:143`
  - Problem: focus held by hidden text field disappears when showKeys false.
  - Fix applied: LaunchedEffect(showKeys) re-requests keyFocus when keyboard hides.
- **AU-12 - Decoder loss can restart desktop stream after leaving screen - `fixed*`**
  - File: `ui/DesktopScreen.kt:794`
  - Problem: posted desktopStartVideo does not check active/current sink.
  - Fix applied: listener active flag + sink identity checked before restart.

## Additional concrete issues

- **AU-13 - SSH password/passphrase shown in clear text - `fixed*`** - `ui/SshScreen.kt:141, 251`; key passphrase and SecretDialog now use PasswordVisualTransformation.
- **AU-14 - Per-card quick-action layout not shared - `open`** - `ui/ConnectScreen.kt:130-135`; stale card state can overwrite another card's changes; hoist layout state.
- **AU-15 - Peer video sink can be cleared by stale view - `fixed*`** - `ui/PeerScreen.kt:184, 202-207`; sink identity guard, stale DisposableEffect clear removed, player/surface nulled on destroy.
- **AU-16 - Native gamepad helper ignores plugin/wait errors and blocks all pads on one bad update - `open`** - `native/pad/src/main.rs:44-56`; handle plugin failure/report pad, avoid blocking stdin loop.
