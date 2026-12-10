# ExamGuard Desktop Companion Agent

Lightweight OS-level proctoring companion service that runs locally on Windows, macOS, or Linux alongside the candidate's browser.

## What It Genuinely Detects
1. **Remote Desktop & VNC Processes (`tasklist` / `ps`):** `parsecd.exe` / `pservice.exe` (Parsec), `tvnserver.exe` / `tvnviewer.exe` (TightVNC), `AnyDesk.exe`, `TeamViewer.exe`, `rustdesk.exe`, `remoting_host.exe` (Chrome Remote Desktop), `mstsc.exe` (RDP), `ultraviewer`, `nxserver`, plus any custom terms configured in the exam's `prohibitedList`.
2. **Active Remote Desktop Network Sockets (`netstat` / `ss`):** TCP listeners and established connections on `3389` (RDP), `5800`/`5900`/`5901` (TightVNC / VNC), `5938` (TeamViewer), and `7070` (AnyDesk).
3. **Windows Remote Session & Virtual Display Drivers:** Win32 `TerminalServerSession` (`SM_REMOTESESSION`) and virtual display adapters (`Parsec Virtual Display Adapter`, TightVNC Mirage Driver).

## Usage

### Option A: One-Time Zero-Friction Windows Setup (Recommended)
Run once as the signed-in Windows user (no Administrator prompt needed):

```bash
cd agent
npm run setup:windows
```
Or double-click `setup-windows.cmd`. This registers:
- **`examguard://` deep-link handler** so the candidate browser can click **Launch & Connect Agent** without opening any terminal.
- **Silent per-user Windows Startup service** (`HKCU\...\Run\ExamGuardAgent`) listening idly on `http://127.0.0.1:47123` so future exams auto-pair transparently when the exam opens.

Remove anytime via `npm run uninstall:windows`.

### Option B: Manual Launch per Session

```bash
cd agent
npm start
```

Or on Windows, double-click `start-agent.bat`. Then click **Auto-Connect Local Agent** inside the ExamGuard exam screen (or open `http://127.0.0.1:47123/`).

## Standalone Installer / Binary Build (For External Candidates)
If an organization configures **Require Desktop Companion Agent** (`agentRequired: true`) and invites external candidates without Node.js:

```bash
cd agent
npm run build:exe       # Windows self-installing binary -> agent/dist/examguard-agent.exe
npm run build:installer # Wraps in Inno Setup wizard if ISCC.exe is installed -> agent/dist/ExamGuard-Agent-Setup.exe
npm run build:mac       # macOS   -> agent/dist/examguard-agent-mac
npm run build:linux     # Linux   -> agent/dist/examguard-agent-linux
```

Any binary placed in `agent/dist/` is automatically detected by `GET /api/agent/installer-info` and served directly to candidates via `GET /api/agent/download/:platform` (or redirected to `AGENT_DOWNLOAD_WIN_URL` / `AGENT_DOWNLOAD_MAC_URL` / `AGENT_DOWNLOAD_LINUX_URL` if hosted on GitHub Releases or S3). When a candidate double-clicks `examguard-agent.exe`, it automatically copies itself to `%LOCALAPPDATA%\ExamGuardAgent`, registers `examguard://` + Windows Startup, and starts listening silently on `http://127.0.0.1:47123`.
