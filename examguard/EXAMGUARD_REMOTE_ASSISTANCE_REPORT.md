# ExamGuard – Remote Assistance Detection, Prevention & Examination Integrity Report

**Generated:** 2026-12-14  
**Agent Version:** `2.0.0` | **Registry Version:** `2026.12.14`

---

## 1. Architecture Overview

ExamGuard pairs a browser-based examination platform (React + CRACO frontend, Express + MongoDB + Redis/in-memory backend) with a local **Desktop Companion Agent** listening on `127.0.0.1:47123` (`agent/index.js`).

```text
Candidate PC
 ├── Browser Exam UI (ExamInstructions.jsx, ExamRunner.jsx, MediaMonitor.jsx)
 │    └── Probes 127.0.0.1:47123/readiness, /health, /pair (with examguard:// protocol fallback)
 └── ExamGuard Desktop Companion Agent v2.0.0 (127.0.0.1:47123)
      ├── registry.js         (14 remote-access apps + accessibility allowlist, v2026.12.14)
      ├── scanner.js          (PE metadata, Authenticode, services, window titles, deltas)
      ├── networkMonitor.js   (PID-attributed TCP/UDP netstat monitor)
      ├── sessionDetector.js  (qwinsta, SM_REMOTESESSION, 5-stage state classifier)
      └── managedMode.js      (read-only readiness + Windows AssignedAccess/WDAC check)
           │  Authenticated JWT telemetry & heartbeats (monotonic seq + eventId)
           ▼
Express Backend (backend/src/routes/index.js)
 ├── /api/agent/config, /heartbeat, /telemetry, /security-events
 ├── remoteAssistanceRiskEngine.js  -> RemoteAccessDetection, RiskAssessment, ExamSession
 ├── sessionSweeper.js              -> emits monitoring_interrupted on heartbeat timeout
 └── /api/admin/security/remote-access* (summary, list, detail, review, export CSV)
           │  Real-time SSE via securityBus
           ▼
Admin & HR Dashboards (RemoteAssistancePanel.jsx)
```

---

## 2. Supported Application Registry (`agent/registry.js`)

| Category | App ID | Display Name | Executables / Key Signals | Known Ports |
|---|---|---|---|---|
| `remote_desktop` | `anydesk` | AnyDesk | `anydesk.exe`, `AnyDesk`, PE `AnyDesk Software GmbH` | 6568, 7070 |
| `remote_desktop` | `teamviewer` | TeamViewer | `teamviewer.exe`, `teamviewer_service.exe`, `teamviewer_desktop.exe`, PE `TeamViewer Germany GmbH` | 5938 |
| `remote_desktop` | `rustdesk` | RustDesk | `rustdesk.exe`, `RustDesk`, PE `Purslane Ltd` | 21115–21119 |
| `remote_desktop` | `splashtop` | Splashtop | `srserver.exe`, `srservice.exe`, `sragent.exe`, `strwinclt.exe` | 6783–6785 |
| `remote_gaming` | `parsec` | Parsec | `parsecd.exe`, `pservice.exe`, `parsec.exe`, Parsec Virtual Display Adapter | 8000–8002 |
| `remote_gaming` | `moonlight` | Moonlight / Sunshine | `moonlight.exe`, `sunshine.exe`, `SunshineService` | 47984, 47989–48010 |
| `vnc` | `tightvnc` | TightVNC | `tvnserver.exe`, `tvnviewer.exe`, PE `GlavSoft LLC`, Mirror Driver | 5800, 5900–5902 |
| `vnc` | `ultravnc` | UltraVNC | `winvnc.exe`, `vncviewer.exe`, `uvnc_service` | 5800, 5900 |
| `vnc` | `realvnc` | RealVNC | `vncserver.exe`, `vncserverui.exe`, `vncviewer.exe`, PE `RealVNC Limited` | 5900, 5999 |
| `windows_remote` | `windows_rdp` | Windows Remote Desktop (RDP) | `mstsc.exe`, `rdpclip.exe`, `msrdc.exe`, `qwinsta` active RDP/ICA, `SM_REMOTESESSION` | 3389 |
| `windows_remote` | `quick_assist` | Microsoft Quick Assist | `quickassist.exe`, `msra.exe`, window titles | 443 (WebRTC/SignalR; requires process/window match) |
| `browser_remote` | `chrome_remote_desktop` | Google Chrome Remote Desktop | `remoting_host.exe`, `remoting_desktop.exe`, `remoting_assistance_host.exe`, `chromoting` service | WebRTC / process + title |
| `enterprise_support` | `connectwise_control` | ConnectWise Control (ScreenConnect) | `screenconnect.clientservice.exe`, `screenconnect.windowsclient.exe` | 8040, 8041 |
| `enterprise_support` | `dwservice` | DWService | `dwagent.exe`, `dwagsvc.exe`, `DWAgent` | 443 (caught via process/service/PE metadata) |
| `screen_share` | `obs_studio` | OBS Studio (companion) | `obs64.exe`, `obs32.exe` | 4455 |

### Renamed Executable & False-Positive Controls
- **PE Metadata & Masquerade Detection:** `scanner.js` inspects PE `OriginalFilename`, `ProductName`, `CompanyName`, and Authenticode signer fields. If an executable is renamed (for example, TightVNC or AnyDesk renamed to `microsoft_helper.exe`), vendor PE metadata flags `pe_metadata_masquerade`. Binaries impersonating Windows system names outside `System32`/`SysWOW64` without a valid Microsoft signature flag `masqueraded_system_name`.
- **Accessibility & Benign Software Allowlist:** `ACCESSIBILITY_AND_BENIGN_ALLOWLIST` protects `narrator.exe`, `magnify.exe`, `osk.exe`, `nvda.exe`, `jaws`, `sapisvr.exe`, `ctfmon.exe`, `textinputhost.exe`, `examguard-agent.exe`, and `microsoftedgeupdate.exe`.
- **Generic Platform Vendor Guard:** `GENERIC_PLATFORM_PUBLISHERS` excludes standalone substring matches on generic platform names (`Microsoft Corporation`, `Microsoft Windows`, `Google LLC`, `Unity Technologies`) so normal `chrome.exe` (HTTPS port `443`) and OS tools do not trigger false positives.

---

## 3. Active Session Classification & Network Monitoring

### Session Stages (`agent/sessionDetector.js`)
1. `installed`: Software/service present only on disk/stopped — **adds 0 risk points**.
2. `running`: Remote assistance executable running without active socket/session proof.
3. `network_active`: Identified remote process owns an active/listening non-loopback connection.
4. `session_suspected`: Multiple independent signals (e.g., process + service + virtual display/window).
5. `session_confirmed`: Authoritative OS confirmation (`SM_REMOTESESSION=true`, active `qwinsta` RDP/ICA session, active Chrome Remote Desktop `remoting_desktop.exe`/`remoting_assistance_host.exe`, or correlated process + established remote-control socket + virtual display).

### Process-Attributed Network Monitor (`agent/networkMonitor.js`)
- Maps `netstat` TCP (`LISTENING`/`ESTABLISHED`) and UDP (`UDP_BOUND`) sockets to owning PID and executable identity without reading packet payloads.
- Normal browser HTTPS (`443`) traffic is ignored unless the owning binary itself is an identified remote-desktop executable.

---

## 4. Risk Scoring (`remoteAssistanceRiskEngine.js`) & Tamper Resilience

- **Dedicated `remoteAssistanceRisk` (0–100):** Stored alongside existing `ExamSession` proctoring risk. Non-double-counted signal weights:
  - `process_running` (+22), `renamed_masquerade` (+28), `service_running` (+12), `network_listening` (+14), `network_established` (+26), `virtual_display` (+18), `window_visible` (+18), `confirmed_remote_session` (+35), `multiple_remote_indicators` (+15), `monitoring_interrupted` (+15), `corroborating_exam_anomaly` (+15).
- **Default Classifications (configurable per exam):** `low` (0–19), `moderate` (20–39), `elevated` (40–59), `high` (60–79), `critical` (80–100).
- **Correlation Guard:** Browser/webcam events (`tab_hidden`, `fullscreen_exit`, `multiple_faces`, `face_missing`, `camera_lost`, `camera_obscured`) only add corroborating weight when active remote-access indicators exist; face absence alone never classifies remote assistance. No algorithmic score auto-disqualifies a candidate.
- **Tamper & Offline Protection (`agent/index.js`, `agentController.js`, `sessionSweeper.js`):**
  - Monotonic sequence numbers (`seq`), per-run `instanceId`, replay & duplicate `eventId` rejection (`seenEventIds`).
  - Crash/restart tracking (`agent-lifecycle.json` -> `agent_restarted`) and bounded disk queue (`pending-events.json`, max 500 payloads -> `network_recovered`).
  - Heartbeat timeout (`AGENT_HEARTBEAT_TIMEOUT_MS`, default 30,000 ms) generates `monitoring_interrupted` alert and marks agent status without terminating the candidate's exam.

---

## 5. Known Limitations & Privacy Controls

- **Browser Sandbox Boundary:** Chrome Remote Desktop outgoing viewer tabs sitting inside Chromium cannot be distinguished from ordinary tabs without native host activity or active CRD window/title visibility (`limitations` documented in `registry.js`).
- **Custom Ports & Outbound TLS Relays:** Enterprise/self-hosted tools tunneled over port `443` rely on process, PE metadata, service, virtual display, and window checks rather than port heuristics.
- **External Hardware & Second Devices:** Hardware HDMI capture cards, KVM switches, and smartphones cannot be detected by OS process/socket monitors and remain outside software detection scope.
- **Privacy & Managed Mode Boundaries (`agent/managedMode.js`):** ExamGuard does not inspect packet contents, capture keystrokes/passwords, or disable Windows Defender, antivirus software, or accessibility tools. Unmanaged personal devices rely on readiness warnings and detection evidence rather than OS kiosk lockdown.

---

## 6. Installation, Troubleshooting & Production Checklist

### Building & Installing the Windows Agent
1. Build standalone binary from `examguard/agent`: `npm run build:exe` -> produces `dist/examguard-agent.exe`.
2. First-run setup registers HKCU auto-start and `examguard://` URI protocol handler (`setup-windows.js`).
3. Host the binary in GitHub Releases and set `AGENT_DOWNLOAD_WIN_URL` on Render (`backend`) so candidates see the one-click download button before exams.

### Troubleshooting
- **Agent offline in browser:** Verify `http://127.0.0.1:47123/health` responds; click **Launch & Connect Agent** (`examguard://pair?...`) or restart `examguard-agent.exe`.
- **Clock skew warnings:** Sync candidate Windows system time (`w32tm /resync`).
- **Missing admin/HR Remote Assistance incidents:** Ensure user role is `admin` or exam-scoped `hr` and verify SSE stream `/api/security/stream` is reachable.

---

## 7. Verified Checks & Completion Summary

### Checks Executed After Final Edit (2026-12-14)
| Check | Scope / Suite | Result |
|---|---|---|
| Agent Unit Tests (`cd examguard/agent; npm test`) | `tests/scanner.test.js` (11 subtests incl. 14-app registry, PE masquerade, `qwinsta`, netstat, allowlist) | **11/11 passed, 0 failed** |
| Agent Live Host Scan (`runFullScan()`) | Live Windows host scan | **Passed** (`findings: 0`, `registryVersion: 2026.12.14`) |
| Standalone Executable Build (`npm run build:exe`) | `@yao-pkg/pkg` `node22-win-x64` (`dist/examguard-agent.exe`, 57,827,172 bytes) | **Exited 0** |
| Backend Tests (`cd examguard/backend; npm test`) | 8 suites (`p0`–`p6` incl. `p6_remote_assistance_upgrade.test.js`) | **8/8 suites, 40/40 tests passed** |
| Frontend ESLint (`npx eslint src`) | `examguard/frontend/src` | **Passed (exit 0)** |
| Frontend Component Tests (`npm test -- --watchAll=false`) | `src/__tests__/AppComponents.test.jsx` | **1/1 suite, 11/11 tests passed** |
| Frontend Production Build (`craco build`) | `examguard/frontend/build` | **Compiled successfully** |

### Upgrade Completion by Phase
| Phase | Area | Status | Notes |
|---|---|---|---|
| 1–2 | Audit & 14-App Modular Windows Registry + PE Masquerade | **100%** | Implemented in `agent/registry.js` & `agent/scanner.js` |
| 3–4 | Active Session Classifier & PID Network Monitor | **100%** | Implemented in `agent/sessionDetector.js` & `agent/networkMonitor.js` |
| 5 | Agent Tamper, Offline Queue, Monotonic `seq`, Heartbeat Timeout | **100%** | Implemented across `agent/index.js`, `agentController.js`, `sessionSweeper.js` |
| 6–7 | Explainable `remoteAssistanceRisk` Engine & Anomaly Correlation | **100%** | Implemented in `remoteAssistanceRiskEngine.js` |
| 8 | Managed Mode Readiness Verification | **100%** | Read-only Windows readiness + AssignedAccess/WDAC check (`managedMode.js`) |
| 9–10 | Backend Models/APIs & Admin/HR Remote Assistance Console | **100%** | `RemoteAccessDetection`, `AgentHeartbeat`, `RiskAssessment`, `ApplicationRegistry`, `RemoteAssistancePanel.jsx` |
| 11–13 | Automated Tests, `examguard-agent.exe` Build & Documentation | **100%** | Verified across all workspaces; controlled live multi-app lab runs on third-party binaries (AnyDesk/Parsec/TightVNC etc.) remain manual QA tasks when deploying to test VMs |
