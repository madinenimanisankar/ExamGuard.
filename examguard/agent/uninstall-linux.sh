#!/usr/bin/env bash
set -euo pipefail
systemctl --user disable --now examguard-agent.service >/dev/null 2>&1 || true
rm -f "$HOME/.config/systemd/user/examguard-agent.service" "$HOME/.local/share/applications/examguard-agent.desktop"
systemctl --user daemon-reload >/dev/null 2>&1 || true
echo "[uninstall-linux] Removed ExamGuard Companion Agent service and desktop handler."
