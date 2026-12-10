# ExamGuard

**Smart Online Assessments. Transparent Proctoring. Trusted Results.**

ExamGuard is a full-stack online examination and rule-based proctoring platform for educational institutions, universities, and recruiting teams. It pairs server-authoritative assessments with configurable browser monitoring, consent-based webcam/audio checks, an isolated coding sandbox, live HR proctor intervention, and an OS-level Desktop Companion Agent for detecting remote desktop software.

> **Core principle:** Detect contextual security signals transparently—never treat a single automated signal as proof of misconduct. Every risk score lists the exact rule breakdown for human review.

---

## Key Capabilities

### 1. Multi-Role Platform & Tenant Isolation
- **Platform Admin (`/admin`):** Verify or suspend companies, manage user status/roles, revoke active sessions, browse cross-company exams/alerts/audit logs, and inspect live system health (`/api/admin/system-health`).
- **HR / Exam Administrator (`/hr`):** Create/edit/publish/close exams, configure section-wise timers and negative marking, manage a reusable **Question Bank** + **CSV/JSON bulk import**, send hashed single-use candidate invitations, monitor active sessions via **SSE**, and export results/CSV/printable reports.
- **Candidate (`/candidate`):** Pre-exam device & agent checks, server-controlled overall & section timers, autosave, multi-language coding editor with custom `stdin` scratch runs, explicit media consent flow, and policy-gated results.

### 2. Coding Assessment & Isolated Sandbox (`examguard/backend/src/services/evaluator.js`)
- Supports **JavaScript, Python, C, C++, and Java** alongside **MCQ, Aptitude, and Descriptive** questions.
- **Tier 1 (Docker):** Runs candidate code in isolated Alpine containers (`examguard/sandbox/Dockerfile`) with `--network=none`, `--read-only`, `--cap-drop=ALL`, CPU/memory/PID limits, and hard timeouts.
- **Tier 2 / Fail-Closed:** Uses `node --permission` + `node:vm` for JavaScript or fails closed to `pending_review` in production if Docker is unavailable.

### 3. Multi-Layer Proctoring & Desktop Companion Agent
- **Browser Signals (Layer A):** Batched tracking of tab switches, window focus loss, fullscreen exits, clipboard/shortcut attempts, multi-display checks, and network disconnects.
- **Webcam & Audio (`MediaMonitor.jsx`):** Local in-browser inference using `@vladmandic/face-api` (`tiny_face_detector` and `face_landmark_68_tiny_model`) for face-not-visible, multiple-face, and head-pose alerts, plus ambient RMS audio detection and bounded evidence capture (MongoDB or private S3/R2 presigned URLs).
- **OS Desktop Companion Agent (`examguard/agent/`):** Scans running OS processes (`tasklist` / `ps`), active TCP ports (`netstat` / `ss` / `lsof`), Windows RDP terminal sessions (`SM_REMOTESESSION`), and virtual display drivers for **Parsec, TightVNC, VNC, AnyDesk, TeamViewer, RustDesk, Chrome Remote Desktop (`remoting_host`), RDP, OBS**, and exam-specific `prohibitedList` entries.
  - Includes standalone self-installing Windows executable packaging (`npm run build:exe`), an Inno Setup script (`examguard/agent/installer/examguard-agent.iss`), `examguard://` deep-link pairing, and backend installer endpoints (`/api/agent/installer-info`, `/api/agent/download/:platform`).
- **Live Proctor Intervention:** HR monitors can issue real-time warning banners or force-terminate sessions over SSE from `ExamMonitor.jsx`.

---

## Repository Structure

```text
examguard/
├── backend/                 # Express + Mongoose REST API, SSE bus, Redis Streams queue, coding evaluator
├── frontend/                # React (CRA + Tailwind + shadcn/ui + @vladmandic/face-api)
├── agent/                   # Cross-platform Desktop Companion Agent + Windows self-installer & Inno Setup script
├── sandbox/                 # Isolated Docker sandbox image for multi-language code execution
├── infra/                   # Nginx reverse proxy & S3 CORS config
├── e2e/                     # Playwright end-to-end tests
├── loadtest/                # Staged load testing scripts & guide
├── docs/                    # Architecture & build stage documentation
└── docker-compose.yml       # API cluster + Redis + Nginx setup
```

---

## Quick Start (Windows PowerShell)

**Prerequisites:** Node.js 18+, MongoDB 6+ (`mongod`), Git (and optionally Redis + Docker).

### 1. Backend
```powershell
cd examguard/backend
copy .env.example .env       # Set JWT_SECRET (64+ hex chars), MONGO_URL, and email settings
npm install
npm run seed                 # Seeds Platform Admin, demo companies, exam, and candidate
npm run dev                  # API on http://localhost:5000
```

### 2. Frontend (second terminal)
```powershell
cd examguard/frontend
copy .env.example .env       # Set REACT_APP_BACKEND_URL=http://localhost:5000
npm install --legacy-peer-deps
npm start                    # App on http://localhost:3000
```

### 3. Desktop Companion Agent (optional locally, or required when `agentRequired: true`)
```powershell
cd examguard/agent
npm run setup:windows        # One-time registration of examguard:// protocol & silent startup
# Or build the standalone candidate executable:
npm run build:exe            # Outputs examguard/agent/dist/examguard-agent.exe
```

### Demo Accounts (`npm run seed`)
| Role | Email | Password |
|---|---|---|
| Platform Admin | `ADMIN_EMAIL` from `.env` | `ADMIN_PASSWORD` from `.env` |
| HR — Acme Technologies (Verified) | `hr@examguard.test` | `Hr@12345` |
| HR — Other Corp (Pending) | `hr2@examguard.test` | `Hr@12345` |
| Candidate | `candidate@examguard.test` | `Candidate@123` |

---

## Key Configuration (`examguard/backend/.env`)

| Variable | Purpose |
|---|---|
| `MONGO_URL`, `DB_NAME` | MongoDB connection string and database name |
| `JWT_SECRET` | Required signing secret (64+ random hex characters) |
| `APP_BASE_URL`, `ALLOWED_ORIGINS` | Frontend origin used in invitation/verification links and CORS |
| `EMAIL_PROVIDER` | `console` (dev logs), `brevo` (HTTPS API), `smtp`, or `resend` |
| `BREVO_API_KEY` / `SMTP_*` / `RESEND_API_KEY` | Provider credentials + `FROM_EMAIL` & `EMAIL_FROM_NAME` |
| `REDIS_URL` | Optional Redis connection for distributed queues, SSE pub/sub, and locks |
| `CODE_SANDBOX_MODE` | `docker` (default), `local`, or `disabled` |
| `MEDIA_STORAGE_PROVIDER` | `mongodb` (default) or `s3` (with `S3_*` credentials for presigned uploads/reads) |
| `AGENT_DOWNLOAD_WIN_URL` | Optional external release URL (e.g., GitHub Releases) for Windows agent downloads |

---

## Running Tests

```powershell
# Backend unit & API suite (Jest + Supertest)
cd examguard/backend
npm test

# Frontend component tests (React Testing Library)
cd ../frontend
$env:CI="true"; npm test -- --watchAll=false

# Companion Agent OS scanner tests
cd ../agent
npm test
```

---

## Honest Scope & Limitations

- **Rule-Based Risk Scoring:** Alerts are computed from configurable weights and thresholds (`0–39` Low, `40–69` Medium, `70–89` High, `90–100` Critical)—not an opaque ML classifier.
- **OS & Hardware Boundaries:** The Desktop Companion Agent detects native remote desktop software (Parsec, TightVNC, AnyDesk, TeamViewer, RustDesk, Chrome Remote Desktop, RDP, OBS) when installed and running. Browser-only web meetings inside tabs are flagged via tab-switch/focus-loss events rather than by website name; external phones or hardware capture cards cannot be blocked by software alone.
- **Production Infrastructure:** Build `examguard-sandbox:latest` on a Docker-capable Linux host for full container isolation across Python/C/C++/Java, configure Redis (`REDIS_URL`) for multi-worker SSE, and code-sign `examguard-agent.exe` if distributing broadly without Windows SmartScreen warnings.
