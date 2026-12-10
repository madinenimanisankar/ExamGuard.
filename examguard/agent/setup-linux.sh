#!/usr/bin/env bash
set -euo pipefail
AGENT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$HOME/.local/share/applications"
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$APP_DIR" "$UNIT_DIR"

BIN="${AGENT_DIR}/dist/examguard-agent-linux"
if [ -x "$BIN" ]; then
  EXEC_URI="${BIN} %u"
  EXEC_BG="${BIN} --background"
else
  NODE_BIN="$(command -v node)"
  EXEC_URI="${NODE_BIN} ${AGENT_DIR}/index.js %u"
  EXEC_BG="${NODE_BIN} ${AGENT_DIR}/index.js --background"
fi

cat > "$APP_DIR/examguard-agent.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=ExamGuard Companion Agent
Exec=${EXEC_URI}
Terminal=false
MimeType=x-scheme-handler/examguard;
NoDisplay=true
EOF

xdg-mime default examguard-agent.desktop x-scheme-handler/examguard >/dev/null 2>&1 || true

cat > "$UNIT_DIR/examguard-agent.service" <<EOF
[Unit]
Description=ExamGuard Companion Agent
After=network.target

[Service]
WorkingDirectory=${AGENT_DIR}
ExecStart=${EXEC_BG}
Restart=on-failure

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload >/dev/null 2>&1 || true
systemctl --user enable --now examguard-agent.service >/dev/null 2>&1 || true
echo "[setup-linux] Registered examguard:// handler and systemd --user background service."
