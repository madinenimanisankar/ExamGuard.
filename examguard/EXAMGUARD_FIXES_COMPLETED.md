# ExamGuard â€“ Completed Backlog Fixes Summary

**Branch:** `examguard-backlog-fixes`
**Audit Baseline Reference:** [EXAMGUARD_BACKLOG_AUDIT.md](file:///C:/Users/madin/Downloads/examguard/examguard/EXAMGUARD_BACKLOG_AUDIT.md)

## Phase 1 â€“ Critical Security Hardening (P0)

### 1. Isolated Coding Evaluation Sandbox
- **Files:** [sandbox/Dockerfile](file:///C:/Users/madin/Downloads/examguard/examguard/sandbox/Dockerfile), [backend/src/services/evaluator.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/services/evaluator.js)
- **Changes:**
  - Created a minimal non-root (`65534:65534`) Node.js 22 + Python 3 Alpine sandbox container image.
  - Replaced direct host execution with container invocations hardened with `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--pids-limit=32`, `--memory=128m`, `--cpus=0.5`, and bounded `/tmp` tmpfs.
  - Added source/input size guards and semaphore concurrency limiting (`MAX_CONCURRENT_CODE_RUNS=8`).
  - Enforced fail-closed behavior (`pending_review`) if Docker is unavailable â€” candidate code never executes on the application host.

### 2. Cookie Clearing & JWT Revocation (`tokenVersion`)
- **Files:** [backend/src/models/User.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/models/User.js), [backend/src/middleware/auth.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/middleware/auth.js), [backend/src/controllers/authController.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/controllers/authController.js), [backend/src/routes/index.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/routes/index.js), [frontend/src/components/Layout.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/components/Layout.jsx)
- **Changes:**
  - Extracted shared `cookieOptions()` used by both `setAuthCookies` and `clearAuthCookies`.
  - Added `tokenVersion` to `User`, embedded `tv` in JWT payloads, and validated `tv === user.tokenVersion` in `requireAuth` and `refresh`.
  - Incremented `tokenVersion` on `resetPassword` and added `POST /api/auth/logout-all` wired to the `"Log out all devices"` header button in `Layout.jsx`.

### 3. Account-Scoped Lockout & Redis Stream Event Durability
- **Files:** [backend/src/services/redisClient.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/services/redisClient.js), [backend/src/services/eventQueue.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/services/eventQueue.js), [backend/src/controllers/securityController.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/controllers/securityController.js)
- **Changes:**
  - Added secondary email-based lockout thresholds alongside IP lockout in `authController.js`.
  - Upgraded `eventQueue.js` to persist security events via Redis Streams (`XADD` before `202` acknowledgement) with `XGROUP` / `XREADGROUP` / `XACK` worker processing (`startStreamConsumer`) and distributed `setNxPx` lock helper.
  - Enforced fail-closed `503 Retry-After: 3` when Redis is required (`NODE_ENV=production` or `REQUIRE_REDIS=1`) instead of dropping into volatile process memory.

---

## Phase 2 â€“ Core Bug Fixes, Config & Automated Testing (P1)

- **Native `bcrypt` Password Hashing:** Replaced pure-JS `bcryptjs` with native C++ `bcrypt` in `authController.js` and `seed.js` (`backend/package.json`), achieving a 3.36x concurrent throughput speedup locally while preserving compatibility with existing `$2a$` hashes.
- **Email Provider Routing & Config Templates:** Fixed `mailer.js` so `EMAIL_PROVIDER` explicitly selects provider (`console`, `smtp`, `resend`, `brevo`, `emergent`) without accidental overrides or personal fallback emails; added env validation in `env.js`; created [backend/.env.example](file:///C:/Users/madin/Downloads/examguard/examguard/backend/.env.example) and [frontend/.env.example](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/.env.example).
- **Auth & Verification Fixes:** Updated `RegisterCompany.jsx` to call `setCompany(data.company || null)` upon registration; updated `authController.resendVerification` to pass `baseUrl(req)`.
- **Test & CI Harness:** Exported `{ createApp, main }` from [backend/server.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/server.js); configured Craco Jest aliases in `frontend/craco.config.js`; added Jest/Supertest (`backend/tests/`), React Testing Library (`frontend/src/__tests__/AppComponents.test.jsx`), Playwright (`e2e/examguard.spec.js`), and GitHub Actions (`.github/workflows/ci.yml`).

---

## Phase 3 â€“ Exam Reliability, Aggregation & Hardening (P2)

- **Server-Side Result Aggregation & Pagination:** Rewrote `buildPaginatedResultRows` in [backend/src/controllers/resultController.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/controllers/resultController.js) using MongoDB `$group` pipelines and page-scoped breakdown lookups, keeping large exams out of Node heap memory.
- **Background Session Expiration Worker:** Added [backend/src/services/sessionSweeper.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/services/sessionSweeper.js) with distributed Redis locking and idempotent `finalizeSessionSubmissions`, wired in `server.js` with index `{ status: 1, endsAt: 1 }` on `ExamSession.js`.
- **Multi-Device Lock (`clientLockId`):** Added `clientLockId` tracking on `ExamSession.js`, validated via `X-Exam-Client-Id` in `attemptController.js` and persisted per browser session in `ExamRunner.jsx`.
- **Section Timers, Negative Marking & Strict Fullscreen:** Pre-filled `defaultNegative` in `ExamQuestions.jsx`; added `currentSection`, `sectionStartedAt`, and `POST /api/attempts/session/:id/next-section` in `attemptController.js`; enforced strict `fullscreen-gate-overlay` in [frontend/src/pages/candidate/ExamRunner.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/pages/candidate/ExamRunner.jsx).
- **Minimal `/api/ready` & Admin Telemetry:** Restricted `GET /api/ready` to `{ ok, db }` and exposed detailed queue/SSE telemetry on admin-only `GET /api/admin/system-health` (`adminController.js`).

---

## Phase 4 â€“ SSE & Deployment Architecture

- **Files:** [backend/Dockerfile](file:///C:/Users/madin/Downloads/examguard/examguard/backend/Dockerfile), [backend/src/controllers/securityController.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/controllers/securityController.js), [frontend/src/utils/api.js](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/utils/api.js), [frontend/src/pages/hr/ExamMonitor.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/pages/hr/ExamMonitor.jsx), [frontend/src/pages/hr/AlertsConsole.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/pages/hr/AlertsConsole.jsx), [frontend/vercel.json](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/vercel.json)
- **Changes:** Added `python3`, `make`, `g++`, and `docker-cli` to `backend/Dockerfile`; switched SSE keepalives to named `event: heartbeat` frames; introduced `SSE_URL` (`REACT_APP_SSE_URL`) with exponential backoff reconnection (`1s`â€“`15s`); removed `/api/:path*` proxy rewrite from `vercel.json` so long-lived SSE bypasses serverless buffering.

---

## Phase 5 â€“ Media Check, Results Analytics & Tech-Debt Cleanup

- **Optional Consent-Gated Media Check:** Added [frontend/src/components/MediaMonitor.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/components/MediaMonitor.jsx) performing purely local luminance (`camera_obscured`), track-loss (`camera_lost`), and RMS energy (`audio_activity`) checks with explicit consent & opt-out, backed by weights/labels in [backend/src/services/securityEngine.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/services/securityEngine.js) and [backend/src/models/Exam.js](file:///C:/Users/madin/Downloads/examguard/examguard/backend/src/models/Exam.js). Updated candidate disclosures in [ExamInstructions.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/pages/candidate/ExamInstructions.jsx).
- **Results Analytics & Print/CSV Upgrades:** Added score distribution (`BarChart`) and security incident breakdown (`PieChart`) via Recharts, average score & flagged session summary stats, `"Print / PDF Report"` (`window.print()` with `print:hidden` layout chrome), and CSV risk/alert columns in [ExamResults.jsx](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/src/pages/hr/ExamResults.jsx) and `resultController.js`.
- **Dead Code & Dependency Cleanup:** Removed 36 unused UI wrapper components (`frontend/src/components/ui/*.jsx`), `frontend/src/hooks/use-toast.js`, `frontend/src/constants/testIds/`, and `backend/yarn.lock`; uninstalled 49 unused frontend packages via `npm uninstall`; added ESLint 9 flat config ([frontend/eslint.config.js](file:///C:/Users/madin/Downloads/examguard/examguard/frontend/eslint.config.js)) and resolved a conditional `useMemo` hook ordering defect in `ExamResults.jsx`.

---

## Infrastructure Requirements Not Verified Locally

Because this workstation has no running Docker daemon, no Redis server, and relies on a single-region Atlas sandbox cluster, the following cannot be validated purely locally and require staging/cloud infrastructure verification:
1. Live execution of candidate JS/Python code inside `examguard-sandbox:latest` Docker containers.
2. Live Redis Streams persistence & multi-worker cluster pub/sub under failover (`REDIS_URL`).
3. 10,000+ concurrent user sustained load testing against dedicated MongoDB Atlas (M10+) and provisioned Redis + horizontal backend replicas.
