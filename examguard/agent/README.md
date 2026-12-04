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

## Standalone Installer / Binary Build (Optional)
If an organization configures **Require Desktop Companion Agent** (`agentRequired: true`) and wants candidates to run a single binary without installing Node.js:

```bash
cd agent
npm run build:exe     # Windows -> agent/dist/examguard-agent.exe
npm run build:mac     # macOS   -> agent/dist/examguard-agent-mac
npm run build:linux   # Linux   -> agent/dist/examguard-agent-linux
```
