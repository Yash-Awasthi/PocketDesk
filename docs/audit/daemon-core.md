# Daemon core audit

Scope: `daemon/src` core/transport/security files. IDs are stable for review.

## DC-01 - Non-ASCII input crashes `timingSafeEqual` - `fixed*`
- Severity: high
- Files: `daemon/src/server.js:301-303`, `daemon/src/http/routes.js:11-15`, `daemon/src/server.js:678`, `daemon/src/totp.js:46-47`
- Problem: checking JS string `.length` before `timingSafeEqual(Buffer.from(...))` crashes with multibyte strings because UTF-8 byte lengths differ.
- Fix applied: compare `Buffer` byte lengths at server/routes/master-token; require 6 ASCII digits in TOTP; recovery hash byte length; top-level HTTP handler try/catch. `cli-server.js:47` still worth checking when reviewing this item.

## DC-02 - `/ui/` and `/vendor/` crash daemon with EISDIR - `fixed*`
- Severity: high
- File: `daemon/src/http/static.js:33-38`
- Problem: directory paths pass `existsSync`, headers are sent, then `readFileSync(dir)` throws.
- Fix applied: `statSync(...).isFile()` check and read try/catch before writing headers; request handler also catches.

## DC-03 - Password/TOTP guesses bypass pairing budget - `fixed*`
- Severity: high
- File: `daemon/src/server.js:528-540, 682, 688`
- Problem: only bad token called `pairing_budget.fail`; unlimited password/TOTP guesses allowed and scrypt blocks main thread.
- Fix applied: track `failed` on wrong supplied password/TOTP and call `pairing_budget.fail(clientIp)` before closing. Missing credentials still prompt without counting.

## DC-04 - CLI commands launch daemon - `fixed*`
- Severity: high
- File: `daemon/src/index.js:2-20`, `daemon/src/cli.js:276, 310, 352`
- Problem: `manifests`, `agent`, `redmode` implemented in `cli.js` but missing from `COMMANDS`.
- Fix applied: added all three.

## DC-05 - Detached uninstall spawn has no error listener - `fixed*`
- Severity: high
- File: `daemon/src/server.js:371-382`
- Problem: async spawn error crashes daemon.
- Fix applied: attached `child.on("error", () => {})` before `unref()`.

## DC-06 - Corrupt config JSON shape crashes startup - `fixed*`
- Severity: high
- File: `daemon/src/config.js:38-45`
- Problem: `null`/primitive JSON assigned to `cfg`, then property write throws.
- Fix applied: only accept non-null non-array objects; otherwise `{}`.

## DC-07 - Generated token not persisted when config lacks token - `fixed*`
- Severity: high
- File: `daemon/src/config.js:50-51, 107`
- Problem: partial existing config missing token generates a new token on every restart because save is gated on `!persisted`.
- Fix applied: track `generatedToken` and save when token was generated.

## DC-08 - TLS enabled with missing cert/key never regenerates - `fixed*`
- Severity: high
- File: `daemon/src/config.js:60`
- Problem: generation skipped if cert file missing but `tls.enabled` true, or stale cert/key mismatch.
- Fix applied: generate when either cert or key file is missing; set `tls.enabled=false` if generation fails.

## DC-09 - Devices store ignores `RH_HOME` - `fixed*`
- Severity: medium
- File: `daemon/src/devices.js:9-10`
- Problem: relative `POCKETDESK_DATA` resolves against `os.homedir()` only, unlike `config.js`/`logbook.js`; relocated profile splits state and leaves test state in real home. Same pattern exists in chat/scheduler/session-store.
- Fix: resolve relative data dirs against `process.env.RH_HOME || os.homedir()` consistently, keeping absolute `POCKETDESK_DATA`.

## DC-10 - IrohClient close-before-open race and leaked connections - `fixed*`
- Severity: high
- File: `daemon/src/iroh_link.js:291-336, 381-398`
- Problem: async connect/open can complete after `close()` and resurrect link; timeout leaves losing connect promise unclosed; error leaves connection alive.
- Fix applied: timeout timer cleared/unref'd, late connect resolved after timeout closed, readyState checked after connect/openBi, connection closed in catch. Review for any remaining edge cases.

## DC-11 - IrohSocket marks closed without closing connection - `fixed*`
- Severity: high
- File: `daemon/src/iroh_link.js:425-427, 481-497, 650-660`
- Problem: read-loop failure or too-big frame only emits close; QUIC connection and loops stay alive.
- Fix applied: `_closed()` attempts `conn.close(...)` guarded by try/catch. Consider explicit stream/upload cancellation during item review.

## DC-12 - Startup ignores `remoteOn=false` when arming RedMode - `fixed*`
- Severity: high
- File: `daemon/src/server.js:752-757, 783-795`
- Problem: `desktop.redMode = true` and `watchProtected(true)` run before access is created and ignore persisted `remoteOn=false`.
- Fix applied: startup arms redMode/watchProtected only when `config.remoteOn` is on and policy AllowRemoteControl allows.

## DC-13 - CLI pairing URL ignores env ports and assumes TLS - `fixed*`
- Severity: medium
- File: `daemon/src/cli.js:72-88`
- Problem: re-reads config port, ignores `RH_PORT`/`RH_LOCAL_PORT`, uses config flag instead of existing cert/key.
- Fix applied: use `daemonPort`, `RH_LOCAL_PORT`, and TLS only when enabled and cert+key exist.

## DC-14 - PowerShell path interpolation breaks on apostrophes - `fixed*`
- Severity: medium
- File: `daemon/src/cli.js:138`
- Problem: helper path interpolated into single-quoted PowerShell string.
- Fix applied: escape `'` as `''`.

## DC-15 - logbook data can overwrite ts/event fields - `fixed*`
- Severity: low
- File: `daemon/src/logbook.js:46-48`
- Problem: `...redact(data)` spread after `ts`/`event`.
- Fix applied: spread data first, then set `ts`/`event`.

## DC-16 - `attach` detach can drop preceding bytes - `fixed*`
- Severity: low
- File: `daemon/src/cli.js:199-203`
- Problem: preceding bytes sent without await before `process.exit(0)`.
- Fix applied: async handler awaits send before `done("detached")`.

## DC-17 - Pipelined hello/message auth race - `fixed*`
- Severity: medium
- File: `daemon/src/server.js:520-533, 602`
- Problem: auth runs in a `plugins.callHook(...).then` microtask; a second pipelined frame can hit `!ws._authed` first and close with `hello first`.
- Fix: serialize message processing per socket or mark auth synchronously before the hook. Note: plugin `modify` handling was already applied at `server.js:523-540`, but this race remains.

## DC-18 - RedMode protected sweep keeps retrying dead helper - `open (needs approval)`
- Severity: low/verify
- File: `daemon/src/desktop/capture.js:3166-3177`
- Problem: built-in RedMode keeps 2s sweep alive even with no viewers and retries dead helper forever. Confirm intended behavior before changing.
