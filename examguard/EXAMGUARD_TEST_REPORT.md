# ExamGuard â€“ Automated Verification & Test Report

> **Verification Date:** 2026-12-04
> **Git Branch:** `examguard-completion`
> **Environment:** Windows 11 Â· Node.js v22.21.0 Â· Google Chrome (Playwright) Â· MongoDB Atlas

All test runs below were executed **after the final source edits** on branch `examguard-completion`.

---

## 1. Desktop Companion Agent Tests (`cd examguard/agent; npm test`)
- **Runner:** Node.js built-in test runner (`node --test tests/scanner.test.js`)
- **Result:** **4 / 4 tests passed, 0 failed** (`exit code 0`, `154.8 ms`)
- **Verified Scenarios:**
  1. Windows `tasklist` CSV parsing detecting Parsec (`parsecd.exe`) & TightVNC (`tvnserver.exe`).
  2. Linux/macOS process matching against default and custom `prohibitedList`.
  3. Active TCP port detection via `netstat` (`:5900` TightVNC & `:7070` AnyDesk remote endpoints).
  4. Virtual display / RDP session detection (`Parsec Virtual Display`, `RDP-Tcp`).

---

## 2. Backend Automated Test Suite (`cd examguard/backend; npm test`)
- **Runner:** `jest --runInBand`
- **Result:** **7 / 7 test suites passed, 29 / 29 tests passed, 0 failed** (`exit code 0`, `7.818 s`)
- **Suites Verified:**
  - `tests/p0_security.test.js`: Fail-closed coding evaluator (`pending_review`), input bounds, `cookieOptions()` parity, production Redis fail-closed `503`.
  - `tests/p1_auth_rbac.test.js`: Legacy `$2a$` hash verification via native `bcrypt`, `tokenVersion` revocation, `/auth/logout-all`, RBAC & tenant `scopedExam` `404` isolation, dual IP+email lockout mocks.
  - `tests/p1_exam_attempts_security.test.js`: End-to-end exam create â†’ publish â†’ start â†’ paired agent `403`/active flow â†’ MCQ evaluation â†’ submission â†’ zero candidate risk leakage.
  - `tests/p2_reliability.test.js`: Minimal `/api/ready` vs admin-only `/api/admin/system-health` (`403`/`200`), 10,000-submission synthetic server-side pagination (`500` sessions Ã— `20` questions), atomic `sessionSweeper` single-worker claim.
  - `tests/p3_companion_agent.test.js`: Agent JWT authentication vs access token rejection (`401`), `/api/agent/heartbeat`, `/api/agent/telemetry` with 60s dedup, stale heartbeat transition.
  - `tests/p4_sandbox_hardening.test.js`: Docker isolation flags (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--pids-limit=32`, `--memory=128m`), unsupported/oversized payload rejection, fail-closed `pending_review` on malicious code, exam-level `defaultNegative` MCQ scoring.
  - `tests/p5_admin_and_exam_config.test.js`: `validateExamPayload()` preservation of `negativeMarking`/`sections`/`resultVisibility`, `SecurityEvent` schema acceptance of `source: 'agent'`, dual IP+account lockout tracking & suspended user `403`, admin self-protection (`400` self-suspend/self-role-change) + `AuditLog` writes, and expanded `buildPaginatedResultRows` analytics (`registeredCandidates`, `highestScore`, `lowestScore`, `passRate`, `riskDistribution`, `questionAnalytics`).

---

## 3. Frontend Lint, Component Tests & Production Build (`examguard/frontend`)
- **ESLint 9 (`npx eslint src`):** **0 errors, 0 warnings** (`exit code 0`).
- **React Testing Library (`$env:CI="true"; npm test -- --watchAll=false`):** **1 / 1 suite passed, 8 / 8 tests passed, 0 failed** (`13.193 s`):
  1. `Login`: duplicate submission lock & loading state.
  2. `RegisterCompany`: updates both `setUser` and `setCompany`.
  3. `AlertsConsole`: distinguishes `Simulated Demo` & `Companion Agent` evidence badges cleanly.
  4. `AdminDashboard`: switches to `System Health` tab and displays MongoDB/memory telemetry.
  5. `ExamMonitor`: renders live session rows cleanly.
  6. `ExamResults`: displays expanded stats, Recharts visualizations, and Print/PDF trigger.
  7. `MediaMonitor`: consent banner + explicit candidate opt-out (`media-monitor-declined`).
  8. `ExamRunner`: blocks behind Desktop Companion Agent gate until agent pairs.
- **Production Build (`npm run build`):** **Compiled successfully** (`craco build`), main JS bundle `123.87 kB` gzipped.

---

## 4. Password Hashing & Progressive Load Benchmarks
Executed live against our in-process Express server (`http://127.0.0.1:5000`) connected to MongoDB Atlas:
- **Bcrypt 24-Concurrent Cost-10 Benchmark:**
  - `bcryptjs` (JS): `1834.9 ms`
  - Native `bcrypt` (C++): `436.0 ms` (**4.21x speedup**, legacy `$2a$` verified `true`)
- **Load Test (`loadtest/load_test.js`):**
  - **Stage 100 (`GET /api/health`, concurrency 25):** `100` requests in `96 ms` â†’ **1,041.67 RPS**, **0% errors**, p50 `21.71 ms`, p95 `51.01 ms`, p99 `51.71 ms`.
  - **Stage 500 (`GET /api/ready`, DB ping included, concurrency 50):** `500` requests in `227 ms` â†’ **2,202.64 RPS**, **0% errors**, p50 `20.80 ms`, p95 `32.99 ms`, p99 `37.11 ms`.

---

## 5. Playwright End-to-End Browser Verification (`npx playwright test`)
- **Result:** **1 passed (`16.4 s` test duration, `18.1 s` total runner time, `exit code 0`)**
- **Verified Live Flows (`http://localhost:3000` -> `http://127.0.0.1:5000` -> MongoDB Atlas):**
  - `GET /api/ready` â†’ `200` (`{"ok":true,"db":"connected"}`)
  - `GET /api/admin/system-health` unauthenticated â†’ `401`
  - **Admin flow:** login (`200`) â†’ Overview (`200`), Users tab (`200`), Cross-Company Exams tab (`200`), System Health tab (`200`) â†’ logout.
  - **HR flow:** login (`200`) â†’ Dashboard (`200 /exams`) â†’ Alerts Console (`200 /security/alerts`) â†’ logout.
  - **Candidate flow:** login (`200`) â†’ Candidate Dashboard (`200 /attempts/my`, confirmed `risk-badge` count `0`) â†’ Log out all devices (`200 /auth/logout-all`).
