# ExamGuard – Production Deployment Guide

This guide documents environment setup, container sandbox preparation, backend/frontend deployment (Docker, Render, Vercel), Companion Agent usage, and load testing on branch `examguard-completion`.

---

## 1. Environment Variables (No Real Secrets in Git)

Copy templates before setting credentials (never commit `.env`):
- Backend: [backend/.env.example](file:///c:/Users/madin/Downloads/examguard/examguard/backend/.env.example)
- Frontend: [frontend/.env.example](file:///c:/Users/madin/Downloads/examguard/examguard/frontend/.env.example)

### Backend Checklist
| Variable | Requirement | Production Guidance |
|---|---|---|
| `NODE_ENV` | `production` | Enables strict Redis Stream durability (`503` fail-closed on outage) & `Secure; SameSite=None` cookies for cross-domain SPAs |
| `JWT_SECRET` | ≥64 hex chars | Generate cleanly via `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `MONGO_URL`, `DB_NAME` | Atlas URI (`M10+` prod) | Set `MONGO_MAX_POOL_SIZE=50` when scaling high-concurrency sessions |
| `REDIS_URL` | Required in prod | `redis://` or `rediss://`; powers `eventQueue` Streams, SSE Pub/Sub fan-out, & distributed sweeper locks |
| `TRUST_PROXY` | `1` behind TLS proxy | Ensures rate limits and IP lockouts use client IP instead of load balancer IP |
| `CORS_ORIGIN`, `APP_BASE_URL` | Exact HTTPS origins | e.g. `https://examguard.vercel.app` |
| `EMAIL_PROVIDER` | Explicit choice | `console` (dev), `smtp`, `brevo`, or `resend` + matching credentials |
| `CODE_SANDBOX_MODE`, `SANDBOX_DOCKER_IMAGE` | `docker` | Build `./sandbox` image first; use `disabled` only if no Docker daemon is available |

### Frontend Checklist (`Vercel`)
- `REACT_APP_BACKEND_URL`: Direct backend origin (e.g. `https://examguard-api.onrender.com`)
- `REACT_APP_SSE_URL`: Same direct backend origin so `EventSource` bypasses serverless function timeouts
- [frontend/vercel.json](file:///c:/Users/madin/Downloads/examguard/examguard/frontend/vercel.json) intentionally rewrites **only** SPA routes (`/(.*) -> /index.html`).

---

## 2. Coding Sandbox Container Setup

Build the non-root Alpine execution image from [sandbox/Dockerfile](file:///c:/Users/madin/Downloads/examguard/examguard/sandbox/Dockerfile):

```bash
docker build -t examguard-sandbox:latest ./sandbox
```

Runtime isolation flags applied automatically by [backend/src/services/evaluator.js](file:///c:/Users/madin/Downloads/examguard/examguard/backend/src/services/evaluator.js):
- `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`
- `--pids-limit=32`, `--memory=128m`, `--memory-swap=128m`, `--cpus=0.5`, `--user=65534:65534`

If Docker is absent or unreachable, coding evaluations fail closed to `pending_review` and **never** spawn code on the host OS.

---

## 3. Docker Compose / Nginx / Cluster Deployment

Use [docker-compose.yml](file:///c:/Users/madin/Downloads/examguard/examguard/docker-compose.yml) and [infra/nginx.conf](file:///c:/Users/madin/Downloads/examguard/examguard/infra/nginx.conf) (which configures `proxy_buffering off` and long read timeouts for SSE `/api/security/stream`):

```bash
docker compose up -d --build
```

For multi-core VM / container scaling, run `node backend/cluster.js` (`WEB_CONCURRENCY=4` or matching vCPU count) with `REDIS_URL` enabled so SSE events propagate across workers.

---

## 4. Render + Vercel Split Deployment Notes

1. **Render Web Service (Backend):**
   - Root directory: `examguard/backend` (or Docker build from `backend/Dockerfile`)
   - Health check path: `/api/ready`
   - Use an **always-on** plan for live assessments (free tiers sleep and terminate open SSE streams)
2. **Vercel Project (Frontend):**
   - Root directory: `examguard/frontend`
   - Build command: `npm run build` · Output directory: `build`
3. **Desktop Companion Agent (`examguard/agent/`):**
   - Run locally on candidate workstation (`node agent/index.js --api https://your-api --token <pairing-jwt>`) or configure custom browser protocol/installer wrapper pointing to [agent/index.js](file:///c:/Users/madin/Downloads/examguard/examguard/agent/index.js).

---

## 5. Staging Load Verification

Run the progressive stages defined in [loadtest/README.md](file:///c:/Users/madin/Downloads/examguard/examguard/loadtest/README.md) against your staging endpoint:

```bash
node loadtest/load_test.js --url https://your-staging-api --stage 1000 --concurrency 100
node loadtest/load_test.js --url https://your-staging-api --stage 5000 --concurrency 200 --endpoint /api/ready
node loadtest/load_test.js --url https://your-staging-api --stage 10000 --concurrency 250 --endpoint /api/ready
```
