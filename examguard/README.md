# ExamGuard

**Smart Online Assessments. Rule-Based Proctoring. Trusted Results.**

ExamGuard is an online examination and security monitoring platform for companies, universities, and HR teams, featuring a fail-closed Docker coding sandbox, a cross-platform Desktop Companion Agent, an explainable rule-based behavioral engine, live SSE monitoring, HR results analytics, and full platform administration.

> **Honest scope**
> - A web browser alone cannot reliably enumerate OS processes. Browser monitoring (**Layer A**) captures tab switches, focus loss, fullscreen exits, clipboard/shortcut attempts, multi-tab/multi-device locks, and optional local webcam/audio indicators (`MediaMonitor.jsx`, using native browser `FaceDetector` when supported plus luminance/RMS heuristics; zero raw media uploaded).
> - OS-level detection of remote desktop tools (`Parsec`, `TightVNC`, `AnyDesk`, `TeamViewer`, `RustDesk`, Windows RDP) runs inside the signed **Desktop Companion Agent** (`examguard/agent/`, **Layer B**), tagged `Companion Agent` in alerts. Development simulation triggers are explicitly tagged `Simulated Demo`.
> - Coding submissions execute inside an isolated non-root Alpine Docker container (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--pids-limit=32`, `--memory=128m`) and fail closed to `pending_review` if Docker is unavailable — untrusted code is never executed on the host OS.
> - Behavioral risk scoring (`0–100`) is deterministic and rule-based, not an ML classifier. Every alert displays its exact contributing signals, weights, categories, and detection source.

---

## Architecture

```
┌───────────────────────────┐  REST + SSE  ┌──────────────────────────────┐        ┌─────────────┐
│  React SPA (Craco/Tailwind│ ───────────► │  Express.js REST API         │ ─────► │  MongoDB    │
│  + Recharts, lazy routes) │  JWT cookies │  - auth (native bcrypt)      │ Mongoose│  Atlas / DB │
│  - Admin Governance (7tab)│ ◄─────────── │  - scoped exams/questions    │  pool  └─────────────┘
│  - HR Monitor & Results   │  httpOnly    │  - fail-closed sandbox       │               ▲
│  - Candidate Exam Runner  │              │  - rule engine + SSE bus     │ ───► Redis Streams / PubSub
└───────────────────────────┘              └──────────────────────────────┘
               ▲                                          ▲
               │ pairing JWT                              │ /api/agent/heartbeat & telemetry
┌─────────────────────────────────────────────────────────────────────────┐
│  Desktop Companion Agent (examguard/agent/)                             │
│  - Scans running processes, TCP remote-desktop ports & RDP displays     │
└─────────────────────────────────────────────────────────────────────────┘
```

Three roles: **Platform Administrator (`admin`)**, **HR (`hr`)**, and **Candidate (`candidate`)**. Tenant isolation scopes HR data to the verified company (`404` on foreign records).

## Repository Layout

```
examguard/
├── backend/                  # Express + Mongoose API, cluster entrypoint, Jest tests (p0-p5)
├── frontend/                 # React 19 SPA, RTL tests, ESLint 9, Vercel SPA config
├── agent/                    # Desktop Companion Agent + OS scanner unit tests
├── sandbox/                  # Hardened Alpine Docker execution image for coding evaluation
├── loadtest/                 # Progressive zero-dep load test CLI (stages 100..10,000)
├── e2e/                      # Playwright Chromium end-to-end suite
├── infra/                    # Nginx SSE reverse-proxy config
├── docker-compose.yml        # Multi-replica API + Redis + Nginx + Frontend stack
├── EXAMGUARD_COMPLETION_REPORT.md
├── EXAMGUARD_IMPLEMENTED_FEATURES.md
├── EXAMGUARD_REMAINING_LIMITATIONS.md
├── EXAMGUARD_TEST_REPORT.md
└── EXAMGUARD_DEPLOYMENT_GUIDE.md
```

## Quick Start (Windows / PowerShell)

Prerequisites: **Node.js 22+**, **MongoDB** (local or Atlas), optional **Redis 7** and **Docker**.

```powershell
# 1) Backend
cd examguard\backend
copy .env.example .env        # set JWT_SECRET (>=64 hex chars), MONGO_URL, ADMIN_EMAIL/ADMIN_PASSWORD
npm install
npm run seed                  # seeds admin, Acme Technologies (verified), Other Corp (pending), demo exam & candidate
npm run dev                   # API on http://localhost:5000

# 2) Frontend (second terminal)
cd examguard\frontend
copy .env.example .env        # REACT_APP_BACKEND_URL=http://localhost:5000
npm install --legacy-peer-deps
npm start                     # App on http://localhost:3000
```

### Seeded Demo Accounts
- **Admin:** configured via `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `backend/.env`
- **HR (Acme Technologies, verified):** `hr@examguard.test` / `Hr@12345`
- **HR (Other Corp, pending):** `hr2@examguard.test` / `Hr@12345`
- **Candidate:** `candidate@examguard.test` / `Candidate@123`

## Verification Commands

```powershell
# Desktop Companion Agent tests
cd examguard\agent; npm test

# Backend Jest + Supertest suites
cd examguard\backend; npm test

# Frontend ESLint, RTL component tests & production build
cd examguard\frontend; npx eslint src; $env:CI="true"; npm test -- --watchAll=false; npm run build

# Staging / Local Load Test
node examguard\loadtest\load_test.js --url http://localhost:5000 --stage 500 --concurrency 50 --endpoint /api/ready
```

For full deployment instructions (Render, Vercel + direct SSE origin, Docker Compose, Sandbox container build), see [EXAMGUARD_DEPLOYMENT_GUIDE.md](file:///c:/Users/madin/Downloads/examguard/examguard/EXAMGUARD_DEPLOYMENT_GUIDE.md).
