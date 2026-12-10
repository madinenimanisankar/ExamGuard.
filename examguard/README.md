# ExamGuard

**Smart Online Assessments. Transparent Proctoring. Trusted Results.**

ExamGuard is a full-stack online examination and rule-based proctoring platform for educational institutions, universities, and recruiting teams. It pairs server-authoritative assessments with configurable browser monitoring, consent-based webcam/audio checks, an isolated coding sandbox, live HR proctor intervention, and an OS-level Desktop Companion Agent for detecting remote desktop applications.

> **Core principle:** Detect contextual security signals transparently—never treat a single automated signal as proof of misconduct. Every risk score lists the exact rule breakdown for human review.

---

## Architecture

```text
┌──────────────────────────────┐  REST + SSE  ┌───────────────────────────────┐        ┌──────────────┐
│  React SPA (CRA + Lazy)      │ ───────────► │  Express.js REST API          │ ─────► │  MongoDB     │
│  - Admin Governance Console  │  httpOnly    │  - Auth, RBAC & Audit Logs    │ Mongoose│  users, exams│
│  - HR Portal + Live SSE      │  JWT cookies │  - Exams, QBank & Results     │        │  sessions,   │
│  - Candidate Exam Runner     │ ◄─────────── │  - Security Rule Engine       │        │  media, logs │
│  - Face/Head-Pose/Audio CV   │              │  - Docker/Local Code Sandbox  │        └──────────────┘
└──────────────┬───────────────┘              └──────────────▲────────────────┘                │
               │                                             │                        ┌────────▼───────┐
               ▼                                             │                        │  Redis Streams │
┌──────────────────────────────┐   Signed Agent JWT          │                        │  & SSE Pub/Sub │
│  Desktop Companion Agent     │ ────────────────────────────┘                        └────────────────┘
│  (Windows/macOS/Linux)       │   OS Processes, TCP Ports, RDP & Virtual Displays
└──────────────────────────────┘
```

Three roles: **Platform Admin**, **HR / Exam Administrator**, and **Candidate**. Tenant data is strictly company-scoped (`404` returned on foreign records so existence is never leaked).

---

## Key Features

### Examination & Evaluation Engine
- **Question Types:** MCQ, Aptitude, Descriptive, and Coding (**JavaScript, Python, C, C++, Java**) with custom `stdin` scratch testing.
- **Authoring & Reuse:** Section-wise backend-enforced timers, negative marking, company **Question Bank**, and **CSV/JSON bulk import**.
- **Coding Sandbox (`backend/src/services/evaluator.js`):**
  - **Tier 1 (Docker):** Executes submissions inside isolated containers (`sandbox/Dockerfile`) with `--network=none`, `--read-only`, `--cap-drop=ALL`, CPU/memory/PID caps, and timeouts.
  - **Tier 2 / Fail-Closed:** Uses `node --permission` + `node:vm` for JavaScript or fails closed to `pending_review` in production when Docker is unavailable.

### Proctoring & Desktop Companion Agent
- **Browser Signals (Layer A):** Batched tab switches, window focus loss, fullscreen exits, clipboard/restricted shortcut attempts, multi-display detection, network drops, and multi-tab locks.
- **Consent-Based Webcam & Audio (`frontend/src/components/MediaMonitor.jsx`):** Runs `@vladmandic/face-api` (`tiny_face_detector` + `face_landmark_68_tiny_model`) locally in the browser for face absence, multiple faces, and head-pose away alerts, alongside RMS audio activity monitoring and bounded snapshot/WebM capture (MongoDB or S3/R2 presigned PUT/GET URLs).
- **OS Desktop Companion Agent (`agent/`):** Scans OS processes (`tasklist` / `ps`), active TCP sockets (`netstat` / `ss` / `lsof`), Windows RDP session flags (`SM_REMOTESESSION`), and virtual display adapters for **Parsec, TightVNC, VNC, AnyDesk, TeamViewer, RustDesk, Chrome Remote Desktop (`remoting_host`), RDP, OBS**, and custom `prohibitedList` items.
  - Supports standalone self-installing Windows executables (`npm run build:exe`), Inno Setup packaging (`agent/installer/examguard-agent.iss`), `examguard://` deep-link pairing, and built-in download routes (`/api/agent/installer-info`, `/api/agent/download/:platform`).
- **Live Proctor Intervention (`ExamMonitor.jsx`):** Real-time SSE risk updates, live candidate warning banners, session termination, alert review console (`AlertsConsole.jsx`), and full audit logging.

---

## Repository Layout

```text
examguard/
├── agent/                   # Desktop Companion Agent, OS scanners, self-installer, Inno Setup script
├── backend/                 # Express API, controllers, models, Redis Streams queue, SSE bus, evaluator
├── frontend/                # React SPA (Admin, HR, Candidate portals, MediaMonitor CV models)
├── sandbox/                 # Alpine Docker sandbox for C/C++/Java/Python/Node execution
├── infra/                   # Nginx load balancer config & S3 CORS policy
├── e2e/                     # Playwright end-to-end test suite
├── loadtest/                # Load testing harness & documentation
├── docs/                    # Stage-by-stage build & architecture docs
└── docker-compose.yml       # Clustered API + Redis + Nginx stack
```

---

## Quick Start (Windows PowerShell)

**Prerequisites:** Node.js 18+, MongoDB 6+ (`mongod`), Git. (Optional: Redis, Docker).

```powershell
# 1) Backend
cd backend
copy .env.example .env       # Set JWT_SECRET (64+ hex chars), MONGO_URL, and email config
npm install
npm run seed                 # Creates admin, demo companies, exam, and candidate
npm run dev                  # API on http://localhost:5000

# Optional cluster / Docker scaling:
# npm run start:cluster
# docker compose up --build --scale api=3

# 2) Frontend (second terminal)
cd ../frontend
copy .env.example .env       # REACT_APP_BACKEND_URL=http://localhost:5000
npm install --legacy-peer-deps
npm start                    # App on http://localhost:3000

# 3) Desktop Companion Agent (for local testing or standalone .exe packaging)
cd ../agent
npm run setup:windows        # One-time HKCU examguard:// protocol & silent startup registration
# Or build standalone self-installing Windows binary:
npm run build:exe
```

### Demo Accounts (`npm run seed`)
| Role | Email | Password |
|---|---|---|
| Platform Admin | `ADMIN_EMAIL` from `.env` | `ADMIN_PASSWORD` from `.env` |
| HR — Acme Technologies (Verified) | `hr@examguard.test` | `Hr@12345` |
| HR — Other Corp (Pending) | `hr2@examguard.test` | `Hr@12345` |
| Candidate | `candidate@examguard.test` | `Candidate@123` |

---

## Security & Configuration (`backend/.env`)

- Native `bcrypt` / `bcryptjs` password verification, `httpOnly` JWT access (12h) + refresh (7d) cookies, account + IP+email brute-force lockouts, Mongo operator sanitization, and hashed single-use invitation tokens (`crypto.randomBytes(32)` + SHA-256).
- See [backend/.env.example](./backend/.env.example) for all options (`MONGO_URL`, `REDIS_URL`, `EMAIL_PROVIDER=console|brevo|smtp|resend`, `CODE_SANDBOX_MODE`, `MEDIA_STORAGE_PROVIDER`, `AGENT_DOWNLOAD_WIN_URL`).

---

## Tests

```powershell
# Backend tests (Jest + Supertest)
cd backend; npm test

# Frontend component tests
cd ../frontend; $env:CI="true"; npm test -- --watchAll=false

# Companion Agent tests
cd ../agent; npm test
```

---

## Honest Scope & Limitations

- **Rule-Based Engine:** Risk scoring (`0–39` Low, `40–69` Medium, `70–89` High, `90–100` Critical) is transparent and rule-driven, not a machine learning model.
- **OS & Device Boundaries:** Native remote desktop tools (Parsec, TightVNC, AnyDesk, TeamViewer, etc.) are detected when the candidate runs the Desktop Companion Agent. Pure browser-tab apps are flagged indirectly via tab-switch/focus-loss events; external devices or hardware capture cannot be detected by software alone.
- **Production Requirements:** Run `docker build -t examguard-sandbox:latest ./sandbox` on a Docker host for full multi-language container isolation, configure Redis (`REDIS_URL`) for multi-worker SSE, and code-sign `examguard-agent.exe` before wide public distribution to prevent Windows SmartScreen prompts.
