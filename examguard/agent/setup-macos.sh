#!/usr/bin/env bash
set -euo pipefail
AGENT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/com.examguard.agent.plist"
mkdir -p "$HOME/Library/LaunchAgents"

BIN="${AGENT_DIR}/dist/examguard-agent-mac"
if [ -x "$BIN" ]; then
  PROGRAM_ARGS="<array><string>${BIN}</string><string>--background</string></array>"
else
  NODE_BIN="$(command -v node)"
  PROGRAM_ARGS="<array><string>${NODE_BIN}</string><string>${AGENT_DIR}/index.js</string><string>--background</string></array>"
fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.examguard.agent</string>
  <key>ProgramArguments</key>${PROGRAM_ARGS}
  <key>WorkingDirectory</key><string>${AGENT_DIR}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
</dict>
</plist>
EOF

launchctl unload "$PLIST" >/dev/null 2>&1 || true
launchctl load "$PLIST"
echo "[setup-macos] Installed LaunchAgent ($PLIST)."
