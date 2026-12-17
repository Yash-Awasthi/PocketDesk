# install.md — install PocketDesk end to end

Runbook for an AI agent. Do the section for this OS in order and finish with the user looking at
the PocketDesk pairing page (the QR) for this PC in their browser.

## Ground rules

- Windows installs **elevated by default**: Program Files copy, Scheduled Task `PocketDesk`,
  `RunLevel Highest` (needed to control elevated windows). Pass `-Unelevated` only when the user
  explicitly asks for it: that is a per-user, ordinary-rights install ordinary programs can stop,
  and it cannot control elevated windows.
- The pairing URL carries the master token (full shell control of the PC). Show it to the user;
  never write it into logs, issues or chat transcripts.
- Default ports: daemon `8765` (`wss://<pc>:8765/ws`), loopback page `8775` (`port + 10`),
  phone WebDAV `8785` (`port + 20`), CLI loopback `4679`.
- State dir: `%USERPROFILE%\.pocketdesk` on Windows, `~/.pocketdesk` on macOS/Linux
  (`config.json` holds `port`, `token`, `tls`). `RH_HOME` relocates it; on macOS/Linux
  `bash install.sh --dir <path>` installs there and passes `RH_HOME` to the service. Layout and
  internals: `ARCHITECTURE.md`.
- First run generates a self-signed certificate and enables TLS. Without TLS the daemon answers
  loopback only (phones need TLS).

## Windows (primary)

From a checkout, repo root in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Source .
```

From the network (or double-click `PocketDesk-Install.exe` from a release):

```powershell
irm https://raw.githubusercontent.com/Yash-Awasthi/PocketDesk/master/install.ps1 | iex
```

Flags: `-NoStart` (do not start after install), `-Console` (also install the SYSTEM console
endpoint on port 8766 for lock screen/UAC; one extra UAC prompt), `-Unelevated` (explicit opt-out
of the default elevated install).

The default install needs one UAC approval for the elevated copy. It puts the daemon under
`%LOCALAPPDATA%\PocketDesk\app\daemon` (with private Node and ffmpeg), registers the `PocketDesk`
task, adds the Start-menu shortcut, waits for the daemon to listen and opens the pairing page.

Verify:

```powershell
Test-Path "$env:USERPROFILE\.pocketdesk\config.json"
schtasks /Query /TN PocketDesk
(Get-Content "$env:USERPROFILE\.pocketdesk\config.json" -Raw | ConvertFrom-Json).port
```

## macOS / Linux

Needs Node.js >= 26 and git. Linux also gets ffmpeg, xdotool, xrandr and xclip from the system
package manager when available (Wayland: screen sharing needs an X11 session; the rest works).

From a checkout:

```bash
bash install.sh
```

From the network:

```bash
curl -fsSL https://raw.githubusercontent.com/Yash-Awasthi/PocketDesk/master/install.sh | bash
```

Installs to `~/.pocketdesk/app/daemon`, registers a LaunchAgent (macOS) or a systemd user service
with lingering (Linux), links the CLI at `~/.local/bin/pocketdesk` (or
`~/.pocketdesk/bin/pocketdesk`), and adds an app entry that runs `pocketdesk pair`.

Verify:

```bash
~/.pocketdesk/bin/pocketdesk status
ls ~/.pocketdesk/config.json
```

## Dev run without the installer (any OS)

```bash
cd daemon
npm ci
npm start
```

The banner prints `local`, `websocket`, `hub` (the signed-in This PC page URL with `t=<token>`),
`config` and the TLS state. Leave it running in the background or use the installer above.

## Land the user on the QR page (required end state)

The QR is drawn by the hub's This PC page. `/pair?k=<token>` redirects there
(`/#go=thispc&t=<token>`), on the loopback page (port + 10) or the daemon port.

1. Wait until the daemon answers and `config.json` exists (poll up to ~60 s after install/start):

   ```bash
   curl -s http://127.0.0.1:<port+10>/health    # loopback page, plain HTTP when TLS is on
   # else:
   curl -sk https://localhost:<port>/health      # daemon port
   ```

2. Read `port` and `token` from `config.json`.

3. Open the pairing page in the user's browser:
   - Windows: `Start-Process "http://localhost:<port+10>/pair?k=<token>"` (or run
     `%LOCALAPPDATA%\PocketDesk\PocketDeskLauncher.exe`, which also checks the certificate).
   - macOS: `open "http://localhost:<port+10>/pair?k=<token>"`;
     Linux desktop: `xdg-open "..."`.
   - Use the loopback page URL when `GET http://127.0.0.1:<port+10>/prove?n=<nonce>` returns
     HMAC-SHA256(`token`, `nonce`) hex; otherwise use `https://localhost:<port>/pair?k=<token>`.
   - No browser (headless/SSH): `node daemon/src/cli.js pair` (from `daemon/`) or `pocketdesk pair`
     draws the QR in the terminal and prints the link.

4. Confirm the user sees the QR page, and that scanning it with the PocketDesk Android app pairs
   the phone.

## Verify and troubleshoot

- Status: `node src/cli.js status` (from `daemon/`) or `pocketdesk status`; `node src/cli.js doctor`
  prints every probe with its fix.
- UAC declined: re-run and accept, or pass `-Unelevated` deliberately.
- Port busy / stale daemon: stop first with `pocketdesk stop` or `node src/cli.js stop`; on an
  elevated Windows install use `schtasks /End /TN PocketDesk` or Task Manager as administrator.
- Pairing link empty ("no pairing link yet"): wait a few seconds and run `pair` again.
- Windows Smart App Control: the installer falls back to `open-pairing.ps1` and `run-daemon.ps1`.

## Uninstall

- Windows: `powershell -ExecutionPolicy Bypass -File uninstall.ps1` (asks before deleting settings;
  `-RemoveData` deletes them, `-KeepData` skips the question), or Settings > Apps > PocketDesk.
- macOS/Linux: `bash uninstall.sh` from the checkout (`--purge` also deletes the token and config).
