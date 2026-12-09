#!/bin/bash
# Stops Workbench and removes its LaunchAgent. Keeps your settings, logs and Keychain items.
#   ! ./scripts/uninstall-launch-agent.sh
set -euo pipefail

LABEL="com.cfisher-sd.workbench"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
echo "Workbench stopped and will no longer start at login."
echo
echo "Kept, in case you reinstall. Delete them yourself for a clean slate:"
echo "  Settings and state:  $HOME/Library/Application Support/Workbench"
echo "  Logs:                $HOME/Library/Logs/Workbench"
echo "  Keychain secrets:    Keychain Access, search for the service \"workbench\""
