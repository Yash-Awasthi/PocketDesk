#!/usr/bin/env bash
# Removes the PocketDesk daemon, its autostart, and the control CLI on macOS/Linux.
#   bash uninstall.sh [--purge]   (--purge also deletes the paired token and config)
set -euo pipefail
RH_HOME="${RH_HOME:-${POCKETDESK_DIR:-$HOME/.pocketdesk}}"
PURGE=false
while [ $# -gt 0 ]; do
  case "$1" in
    --purge) PURGE=true ;;
    --dir)
      if [ $# -lt 2 ] || [ -z "${2:-}" ]; then echo "--dir needs a directory path" >&2; exit 1; fi
      case "$2" in --*) echo "--dir needs a directory path" >&2; exit 1 ;; esac
      RH_HOME="$2"; shift ;;
  esac
  shift
done
export RH_HOME

# Stop the running daemon first so its port and files are released.
"$RH_HOME/bin/pocketdesk" stop 2>/dev/null || true

case "$(uname -s)" in
  Darwin)
    # The tray agent is from older installs.
    for AGENT in "$HOME/Library/LaunchAgents/com.pocketdesk.daemon.plist" "$HOME/Library/LaunchAgents/com.pocketdesk.tray.plist"; do
      launchctl unload "$AGENT" 2>/dev/null || true
      rm -f "$AGENT"
    done
    pkill -f PocketDeskTray 2>/dev/null || true
    rm -rf "$HOME/Applications/PocketDesk.app"
    ;;
  Linux)
    systemctl --user disable --now pocketdesk 2>/dev/null || true
    rm -f "$HOME/.config/systemd/user/pocketdesk.service"
    systemctl --user daemon-reload 2>/dev/null || true
    rm -f "$HOME/.local/share/applications/pocketdesk.desktop"
    ;;
esac

rm -f "$HOME/.local/bin/pocketdesk"
rm -rf "$RH_HOME/app" "$RH_HOME/bin"
# Older installs cloned the program into the config dir itself; remove its files but not the config.
if [ -d "$RH_HOME/.git" ]; then
  git -C "$RH_HOME" ls-files -z | (cd "$RH_HOME" && xargs -0 rm -f)
  rm -rf "$RH_HOME/.git" "$RH_HOME/daemon"
fi

if $PURGE; then
  rm -rf "$RH_HOME"
  echo "PocketDesk removed, including the paired token."
else
  echo "PocketDesk removed. The token/config stays in $RH_HOME (use --purge to delete)."
fi
