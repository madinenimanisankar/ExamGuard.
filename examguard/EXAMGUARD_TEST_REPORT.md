# ExamGuard Test & Verification Report

**Last Verified:** Current post-improvement run (branch `main`, uncommitted improvements on top of `f63027c`)

---

## 1. Automated Test Suites

| Layer | Command | Result | Scope & Notes |
|---|---|---|---|
| **Backend (Jest)** | `cd backend; npm test` | **7 / 7 suites, 35 / 35 tests PASS** (`8.05 s`) | Re-verified after final `sessionSweeper.js` fix. Covers security hardening (`p0`), auth/RBAC (`p1`), exam/attempt security (`p1`), reliability/sweeper (`p2`), companion agent (`p3`), C/C++/Java/Python/JS sandbox hardening (`p4`), admin governance, exam config persistence, `head_pose_away` alert creation, and S3 SigV4 presigning (`p5`). |
| **Frontend Unit & Component (RTL/Jest)** | `cd frontend; npm test -- --watchAll=false` | **9 / 9 tests PASS** (`33.896 s`) | Covers login, role dashboards, `ExamQuestions`, `ExamMonitor` (alert sources, `head_pose_away`, no demo simulator), and `ExamRunner` (coding run/submit flow) with mocked API responses (`resetMocks: true`). |
| **Frontend Lint (ESLint)** | `cd frontend; npx eslint src` | **0 errors, 0 warnings** | Verified across `frontend/src` after cleaning unused imports in `badge.jsx`, `calendar.jsx`, and `use-toast.js`. |
| **Frontend Production Build** | `cd frontend; CI=true npm run build` | **PASS** | Compiled cleanly (`123.89 kB` main JS bundle + `324.8 kB` lazy `@vladmandic/face-api` chunk). |
| **Desktop Companion Agent** | `cd agent; npm test` | **4 / 4 tests PASS** (`168.4 ms`) | Verified allowlisted remote desktop / screen-sharing detector behavior and status reporting. |
| **Live End-to-End (Playwright Chrome + MongoDB Atlas)** | `npx playwright test` (via `scratch/run_e2e_and_bench.js`) | **1 / 1 full lifecycle PASS** (`25.8 s` / `27.0 s` total) | Live backend (`127.0.0.1:5000`), live frontend (`127.0.0.1:3000`), real MongoDB Atlas. Exercises `/api/ready`, Admin 4-tab governance, HR `AlertsConsole`, exam config persistence, MCQ (`5` marks) + multi-line Coding (`10` marks), `publish` (`200`), `ExamMonitor`, Candidate invite accept (`200`), `start` (`200`), `Run code` (`Passed 1 / 1`, `PASS`), `Submit exam` (`200`, score `15`), `logout-all` (`200`), HR Results feedback inspection (`Passed 1/1 hidden test cases`), and automatic DB cleanup of temporary `E2E *` documents. |

---

## 2. Live Performance & Load Benchmarks

Measured against the live local backend (`http://127.0.0.1:5000`) connected to MongoDB Atlas:

- **Password Hashing Benchmark:** 24 concurrent password checks — `bcryptjs`: `2991.2 ms` vs native `bcrypt`: `820.2 ms` (**3.65x speedup**, legacy `$2a$` compatibility preserved).
- **Stage 100 (`/api/health`):** `100` requests @ concurrency `25` -> `378 ms`, **264.55 RPS**, `0%` errors (`p50: 64.44 ms`, `p95: 170.4 ms`, `p99: 172.34 ms`, `max: 172.73 ms`).
- **Stage 500 (`/api/ready`):** `500` requests @ concurrency `50` -> `1216 ms`, **411.18 RPS**, `0%` errors (`p50: 110.07 ms`, `p95: 204.07 ms`, `p99: 212.09 ms`, `max: 213.15 ms`).
- **Stateful Exam Flow (`--scenario full`):** `20` iterations @ concurrency `5` (`login -> /attempts/my -> start -> answers -> events/batch`) -> `1572 ms`, **12.72 RPS**, `0` unhandled errors (`start_409: 20` expected on already-submitted seeded demo attempt; `p50: 294.08 ms`, `p95: 702.83 ms`, `max: 720.54 ms`).

---

## 3. Infrastructure & Environment Notes

- **C / C++ / Java Execution:** `sandbox/Dockerfile` installs `python3`, `gcc`, `g++`, `musl-dev`, and `openjdk17-jdk`. On this Windows host, `gcc` and `g++` are not installed (`ENOENT`), so local C/C++ execution cleanly fails closed to `pending_review` as designed; JavaScript (`node --permission` + `vm`) and Python (`python -I`) execute locally, and Docker production handles all five languages inside `--network=none`, `--read-only`, `--cap-drop=ALL`.
- **Optional Object Storage (`S3` / `R2`):** `mediaStorage.js` + `POST /api/attempts/session/:id/media/presign` are unit-tested (`p5_admin_and_exam_config.test.js`); live bucket uploads require setting `MEDIA_STORAGE_PROVIDER=s3` and `S3_*` credentials in `backend/.env`.
- **Docker Build / Live Redis / SMTP:** Not exercised on this local machine because no Docker daemon or hosted Redis/SMTP credentials are attached locally.
