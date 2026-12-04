# ExamGuard – Implemented Features Inventory

Every feature listed below exists in source code on branch `examguard-completion` and operates without fabricated telemetry.

## 1. Authentication, Sessions & Access Control
- **Company + HR Registration & Email Verification:** Cryptographic token generation (`sha256` hashed at rest), configurable email provider (`console`, `smtp`, `brevo`, `resend`), verification resend preserving `baseUrl`.
- **Candidate Invitation & Onboarding:** Unique token lookup (`/api/invitations/lookup/:token`), registration + existing-account invitation acceptance (`/api/auth/candidate/accept-invitation`).
- **Session Lifecycle & Revocation:** HTTP-only `access_token` (15m) & `refresh_token` (7d) with unified `cookieOptions()`, global revocation via `User.tokenVersion` (`POST /api/auth/logout-all`, password reset, admin suspension/revocation).
- **Account Status & Brute-Force Controls:** Dual `${req.ip}:${email}` (5 attempts) and `email:${email}` (12 attempts) 15-minute lockouts; account status enforcement (`active`, `suspended`, `disabled`) in login, refresh, `requireAuth`, and `requireAgentAuth`.
- **Role-Based Tenant Scoping:** `requireRole('admin'|'hr'|'candidate')`, `requireHr`, and `scopedExam` isolation preventing cross-company access (`404` on foreign company resources).

## 2. Examination Creation, Scheduling & Delivery
- **Multi-Format Question Bank:** MCQ, Aptitude, Coding (starter code/language specs, hidden + example test cases), Descriptive (model answer). Reordering, CRUD, automatic `Exam.totalMarks` recalculation.
- **Exam Configuration Persistence:** Duration (5–600m), schedule window (`startAt`/`endAt`), paper pattern (`questionTypes`), `negativeMarking` (`enabled`, `defaultNegative`), `sections[]` (name + per-section `timeLimitMinutes`), and `resultVisibility` (`manual`, `immediate`, `after_end`).
- **Publishing & Edit Locks:** Verified companies can publish once questions exist; editing locks automatically once candidate sessions start.
- **Candidate Exam Runner (`ExamRunner.jsx`):** Server-clock synchronization (`serverNow`), debounced auto-save, `navigator.sendBeacon`/unload protection, enforced section progression (`next-section`), enforced fullscreen overlay when required, and server-side atomic expiry sweeper (`sessionSweeper.js`).

## 3. Automated & Manual Evaluation
- **MCQ & Aptitude:** Deterministic index scoring with per-question `negativeMarks` OR exam-level `negativeMarking.defaultNegative` fallback.
- **Coding Sandbox Evaluator (`evaluator.js`):** Strict input size & language guards, fail-closed Docker container invocation (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--pids-limit=32`, `--memory=128m`), concurrency semaphore (`MAX_CONCURRENT_CODE_RUNS`), and automatic fail-closed fallback to `pending_review` when Docker is absent.
- **Descriptive Grading:** Authorized HR manual review workflow (`PUT /api/results/submissions/:submissionId`) with custom feedback and audit logging.

## 4. Rule-Based Security Monitoring & Companion Agent
- **Browser Telemetry (`ExamRunner.jsx` & `securityController.js`):** Batched event ingestion (`/api/security/events/batch`), `tab_hidden`, `window_blur` (deduplicated within 1.5s of `tab_hidden`), `fullscreen_exit`, clipboard copy/paste/cut, context menu, restricted shortcuts, `multi_tab` (BroadcastChannel), `multi_device` (`clientLockId` mismatch), `multi_monitor` (`screen.isExtended`), `page_unload`, `network_offline`.
- **Consent-Gated Local Media Check (`MediaMonitor.jsx`):** Opt-in/opt-out banner; zero raw audio/video upload; checks camera track loss (`camera_lost`), frame darkness (`camera_obscured`), native browser `FaceDetector` (`face_missing`, `multiple_faces` when supported by browser), and local AudioContext RMS speech/noise threshold (`audio_activity`) with 30-second event cooldowns.
- **Desktop Companion Agent (`agent/`):** Paired via session-scoped JWT (`agentToken`), heartbeats (`/api/agent/heartbeat`), 5-second OS scanner (`tasklist` / `ps`, active TCP port detection for Parsec/TightVNC/AnyDesk/TeamViewer/RustDesk/RDP via `netstat`, Win32 remote display/session detection), stale-agent timeout transition (`agent_disconnected`), and 60s server finding deduplication (`/api/agent/telemetry`).
- **Explainable Risk Scoring & Real-Time SSE:** Sliding 15-minute weighted window, per-type caps (`5`), multi-category correlation bonus (`+10`), risk tiers (`low` 0–39, `medium` 40–69, `high` 70–89, `critical` 90–100), live SSE `/api/security/stream` with Redis Pub/Sub multi-worker fanout, HR alert review notes, and distinct **Browser signal**, **Companion Agent**, and **Simulated Demo** badges.

## 5. Results, Analytics & Exports
- **Server-Paginated Analytics (`resultController.js` & `ExamResults.jsx`):** Registered count, completed vs pending, highest/lowest/average score, pass rate (≥40%), risk-tier distribution, incident category counts, question-wise average score table, Recharts bar/pie charts, CSV download (`results.csv`), and print-ready CSS (`Print / PDF Report`).

## 6. Platform Administration Console (`AdminDashboard.jsx`)
- **7 Administrative Tabs:** Overview, Companies (search, filter, details modal, verify/suspend/reactivate/revoke), Users (search, role/status filter, manage modal, suspend/disable/reactivate, validated role updates, revoke all sessions, self-protection), Cross-Company Exams & Reports modal, Platform Alerts with source badges, Filterable Audit Logs, and System Health telemetry (MongoDB, Redis, queue stats, SSE subscribers, CPU/memory, active sessions, recent 5xx errors).
