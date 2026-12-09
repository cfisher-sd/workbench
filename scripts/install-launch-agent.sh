#!/bin/bash
# Installs Workbench as a macOS LaunchAgent: it starts at login and restarts if it crashes (or when
# the sidebar's Restart button asks it to).
#
# Run it yourself; the Claude Code sandbox blocks launchctl and ~/Library:
#   ! ./scripts/install-launch-agent.sh
# Run it again after moving the repo or switching Node versions (the plist pins the node binary).
set -euo pipefail

LABEL="com.cfisher-sd.workbench"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/Workbench"
DATA_DIR="$HOME/Library/Application Support/Workbench"
PORT="${WORKBENCH_PORT:-4646}"

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  echo "node is not on PATH. Install Node 24+ and run this again." >&2
  exit 1
fi
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Workbench needs Node 24 or newer (found $("$NODE" --version) at $NODE)." >&2
  exit 1
fi
case "$NODE" in
  *"/.nvm/"*) echo "Note: using nvm's node at $NODE. If you remove that Node version, run this again." ;;
esac

cd "$APP_DIR"
if [ ! -d node_modules ]; then
  echo "Installing dependencies…"
  npm install --no-audit --no-fund
fi
echo "Building the web UI…"
npm run build --silent

mkdir -p "$LOG_DIR" "$DATA_DIR" "$HOME/Library/LaunchAgents"

# launchd starts jobs with a bare PATH; claude, gh and git live in these.
AGENT_PATH="$(dirname "$NODE"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }

cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$APP_DIR/server/src/index.ts")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml "$APP_DIR")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml "$AGENT_PATH")</string>
    <key>WORKBENCH_LAUNCHD</key>
    <string>1</string>
    <key>WORKBENCH_PORT</key>
    <string>$PORT</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>$(xml "$LOG_DIR/workbench.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml "$LOG_DIR/workbench.err.log")</string>
</dict>
</plist>
PLIST
plutil -lint "$PLIST" >/dev/null

DOMAIN="gui/$(id -u)"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"

printf 'Starting Workbench on port %s' "$PORT"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 1 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo
    echo "Workbench is running: http://localhost:$PORT"
    echo "Logs: $LOG_DIR"
    exit 0
  fi
  printf '.'
  sleep 1
done
echo
echo "Workbench did not answer on port $PORT within 30s. Check $LOG_DIR/workbench.err.log" >&2
exit 1
