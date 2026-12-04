# ExamGuard – Remaining Limitations & Infrastructure Boundaries

This document explicitly distinguishes implemented code paths from runtime capabilities that depend on external infrastructure or were intentionally kept honest without simulated AI/ML.

## 1. Docker Daemon Required for Live Coding Execution
- **Behavior Implemented:** `backend/src/services/evaluator.js` and `sandbox/Dockerfile` enforce full Linux container isolation (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--pids-limit=32`, `--memory=128m`).
- **Current Environment Limitation:** Because Docker Engine is not running on the local Windows workstation, coding submissions fail closed to `pending_review` (`score: 0`). Host OS code execution is **never** performed.
- **To Enable in Production:** Run the backend on a Docker-capable Linux host/VM after building `docker build -t examguard-sandbox:latest ./sandbox`.

## 2. Redis Required for Horizontal Multi-Worker Scaling & Production Queues
- **Behavior Implemented:** `backend/src/services/redisClient.js`, `eventQueue.js`, `securityBus.js`, and `sessionSweeper.js` support Redis Streams (`XADD`/`XREADGROUP`/`XACK`), Redis Pub/Sub SSE broadcast across workers, and distributed `SET NX PX` sweeper locks. In `NODE_ENV=production`, `eventQueue` fails closed with HTTP `503 Retry-After: 3` if Redis is disconnected.
- **Current Environment Limitation:** No local Redis instance is running on this workstation; tests fall back to in-memory queue/single-worker behavior or unit mocks.
- **To Enable in Staging/Production:** Provision managed Redis (`REDIS_URL`).

## 3. Genuine Client-Side CV vs Heuristic Monitoring
- **Behavior Implemented:** `MediaMonitor.jsx` uses the browser's native Shape Detection API (`window.FaceDetector`) when supported by Chromium, paired with local frame luminance variance and Web Audio API RMS energy thresholding (30s cooldowns). Zero raw video or audio leaves the candidate browser.
- **Limitation:** Full deep-learning neural models (such as MediaPipe BlazeFace / FaceMesh WASM gaze & 3D head-pose estimation across Firefox/Safari/non-experimental Chrome builds) are not bundled offline, and if `window.FaceDetector` is unavailable in the browser, `MediaMonitor.jsx` explicitly displays `"Heuristic mode: luminance + audio RMS (browser FaceDetector unavailable; no recording)"` rather than faking AI face detections.

## 4. Load Testing Scope (`100` & `500` Verified Locally; `1,000`–`10,000` Tooling Provided)
- **Verified Locally:** `loadtest/load_test.js` was executed against the local Express instance connected to MongoDB Atlas for Stage `100` (`/api/health`: 1041.67 RPS, 0% errors) and Stage `500` (`/api/ready`: 2202.64 RPS, 0% errors).
- **Unverified at Local Single-Process Scale:** True `5,000`–`10,000` concurrent multi-user stateful exam traffic (simultaneous logins, batch event writes, DB aggregation, and SSE fan-out) cannot be meaningfully benchmarked from a single Windows laptop sharing ephemeral loopback ports and home internet RTT to Atlas. Multi-node staging hardware (`M10+` MongoDB Atlas, `Redis 7`, and `cluster.js` behind Nginx) is required for full 10k certification using `node loadtest/load_test.js --stage 5000` / `--stage 10000`.

## 5. Email Delivery & Agent Distribution
- In local development, `EMAIL_PROVIDER=console` returns debug verification/invitation links cleanly without external SMTP credentials. Production deployments must configure `smtp`, `brevo`, or `resend`.
- The Desktop Companion Agent (`examguard/agent/`) currently runs as a Node.js CLI/pairing utility; packaging as a code-signed `.exe` / `.dmg` installer (`pkg` / Electron wrapper) is recommended for non-technical candidate rollout.
