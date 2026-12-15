# ExamGuard — Performance Audit & Optimization Baseline

**Audited:** 2026-12-15  
**Stack:** Node.js 22, Express 4.19, Mongoose 8.5, MongoDB Atlas, React 19 + CRACO, Render + Vercel

---

## 1. Baseline Measurements (Before Optimization)

### A. Hosting & Network Latency (Live Endpoints)
| Endpoint | State | Measured Response | Root Cause |
|---|---|---|---|
| `https://examguard-ir5l.onrender.com/api/health` | Cold (after idle) | **13,023.4 ms** | Render free/idle instance spin-down + Node boot |
| `https://examguard-ir5l.onrender.com/api/health` | Warm (2nd request) | **387.1 ms** | Cross-region HTTPS RTT without DB work |
| `https://examguard-beta.vercel.app/` | Edge static HTML | **407.8 ms** | Initial TLS + HTML document delivery |

### B. Backend + MongoDB Atlas Baseline (Local Node 22 -> Atlas)
- **MongoDB Connection Establish (`connectDB`):** `964.7 ms`
- **Memory RSS:** `125.3 MB`
- **Crypto Microbenchmark (rounds = 10):**
  - Native `bcrypt.compare`: **161.93 ms** avg
  - Pure-JS `bcryptjs.compare` (unused dependency): **191.63 ms** avg
  - `jwt.sign` (`HS256`): **0.324 ms** avg

| Operation / Stage | Concurrency | p50 | p95 | p99 | RPS | Errors | Target |
|---|---|---|---|---|---|---|---|
| `POST /api/auth/login` (single cold/warm) | 1 | 307.3 ms | 338.2 ms | — | — | 0 | < 500 ms |
| `POST /api/auth/login` (10 concurrent) | 10 | 193.9 ms | 390.5 ms | 390.5 ms | 25.39 | 0 | < 500 ms |
| `POST /api/auth/login` (50 concurrent) | 50 | **1,082.1 ms** | **1,787.0 ms** | **1,927.3 ms** | **25.93** | 0 | < 500 ms |
| `GET /api/auth/me` (uncached DB) | 1 | 59.7 ms | — | — | — | 0 | < 200 ms |
| `GET /api/auth/me` (cached) | 1 | 4.95 ms | — | — | — | 0 | < 200 ms |
| `GET /api/auth/me` (10 concurrent) | 10 | 30.2 ms | 37.5 ms | 38.6 ms | 285.16 | 0 | < 200 ms |
| `GET /api/auth/me` (50 concurrent) | 50 | 154.4 ms | **227.2 ms** | 227.6 ms | 200.81 | 0 | < 200 ms |
| `GET /api/auth/me` (100 concurrent) | 100 | 206.0 ms | **334.9 ms** | 339.8 ms | 268.95 | 0 | < 200 ms |
| `GET /api/auth/me` (500 concurrent burst) | 500 | 822.6 ms | 1,440.4 ms | 1,478.4 ms | 309.19 | **208** | < 200 ms |
| `GET /api/admin/overview` (single) | 1 | **303.5 ms** | — | — | — | 0 | < 500 ms |
| `GET /api/admin/overview` (10 concurrent) | 10 | 198.3 ms | **1,117.2 ms** | **1,117.2 ms** | 8.94 | 0 | < 500 ms |
| `GET /api/admin/users` (single) | 1 | 112.4 ms | — | — | — | 0 | < 500 ms |

### C. Frontend Production Bundle (`craco build`)
- `832.*.chunk.js` (lazy CV `@vladmandic/face-api`): **1,323,248 B** raw (`324.8 kB` gzip)
- `main.*.js` (eager entry bundle): **391,860 B** raw (`124.22 kB` gzip)
- `424.*.chunk.js` (lazy `recharts`): **375,162 B** raw (`109.48 kB` gzip)

---

## 2. Identified Bottlenecks & Severity

1. **[CRITICAL] Hosting Cold Starts (13+ seconds on Render Idle)**  
   Render free/idle tier spins down Node after inactivity; first user login/load triggers ~13s wake delay + ~1s Atlas reconnect.
2. **[HIGH] Login Libuv Threadpool Saturation (`login50` p95 = 1,787 ms, capped at ~25.9 RPS)**  
   Node defaults to `UV_THREADPOOL_SIZE=4`. Since native `bcrypt.compare` (cost 10, ~162 ms) executes on libuv worker threads, >4 concurrent logins queue serially in libuv regardless of database speed.
3. **[HIGH] Unnecessary `/auth/me` + `/auth/refresh` 401 Waterfall on Logged-Out Visits**  
   `AuthContext` unconditionally fires `GET /api/auth/me` on mount (even on `/login` or `/` with no session), then Axios interceptor retries `POST /api/auth/refresh`, producing two sequential 401 round-trips and waking cold Render backends before the user even enters credentials.
4. **[HIGH] Sequential Auth DB Queries & Short Cache TTLs**  
   - `login` runs `checkLock` + `User.findOne`, then `bcrypt.compare`, then waits sequentially for `companySummary(user.companyId)` on HR/admin logins, plus up to 4 writes on failed login attempts (`registerFailedAttempt`).
   - `requireAuth` caches users for only `10s` (`user:${sub}`) and `companySummary` for `15s` despite explicit cache invalidation on mutations (`adminController`, `logoutAll`).
5. **[HIGH] `adminController.overview` Runs 10 Parallel Uncached `countDocuments` Queries (`p95 = 1,117 ms`)**  
   10 concurrent admin overview hits issue 100 MongoDB Atlas count queries at once, saturating the 20-connection pool.
6. **[MEDIUM] Missing MongoDB Indexes on Hot Lookups**  
   - `User`: missing `{ verificationTokenHash: 1 }`, `{ resetTokenHash: 1 }`, `{ companyId: 1, createdAt: -1 }`, `{ role: 1, status: 1, createdAt: -1 }`.
   - `Company`: missing `{ status: 1, createdAt: -1 }`, `{ ownerUserId: 1 }`.
   - `Registration`: missing `{ candidateId: 1, createdAt: -1 }` (`myRegistrations` scans all registrations).
   - `Exam`: missing `{ companyId: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`.
   - `AuditLog`: missing `{ actorId: 1, at: -1 }`, `{ action: 1, at: -1 }`.
7. **[MEDIUM] Duplicate Dashboard Refetches & Cache Bypasses in React**  
   - `HRDashboard.jsx` calls `cachedGet('/exams', { force: true })` immediately even when `cachedGet` just served a fresh cache hit.
   - `CandidateDashboard.jsx` always passes `{ force: true }`, ignoring `ttlMs`.
   - `attemptController.getSession` re-queries `Exam` and `Question` directly instead of reusing `loadExamAndQuestionsCached`.
8. **[MEDIUM] Gzip Compression CPU Overhead & DB Pool Tuning**  
   - `gzipMiddleware` uses default zlib compression level (`6`), adding avoidable CPU cost on Render's throttled vCPU (`Z_BEST_SPEED = 1` is ~3–4x faster CPU for JSON).
   - `connectDB()` lacks wire compression (`compressors: ['zlib']`), `family: 4` (avoids slow IPv6 DNS timeouts), `maxIdleTimeMS`, and pool tuning (`maxPoolSize: 50`).
   - `bcryptjs` is installed unused in `backend/package.json` alongside `bcrypt`.

---

## 3. Changes Implemented

1. **Request-ID & Phase Timing Instrumentation (`backend/src/middleware/perf.js`, `backend/server.js`):**
   - Added `X-Request-Id` and `Server-Timing` response headers (`app`, `db_login`, `bcrypt`, `jwt`, `db_user`) with zero-PII structured perf logging for slow requests (`PERF_SLOW_MS=450` or `PERF_LOG=true`).
2. **Login & Auth Middleware Optimization (`backend/server.js`, `backend/cluster.js`, `backend/src/controllers/authController.js`, `backend/src/middleware/auth.js`):**
   - Set `UV_THREADPOOL_SIZE=16` at process startup (`server.js` & `cluster.js`) so concurrent `bcrypt.compare` calls stop saturating Node's default 4-thread libuv pool.
   - Overlapped `companySummary(user.companyId)` concurrently with `bcrypt.compare` on login; increased `user` cache TTL (`10s -> 30s`) and `company` cache TTL (`15s -> 60s`) with existing mutation invalidations preserved.
3. **Database Pool, Compression & Indexes (`backend/src/config/db.js`, `User.js`, `Company.js`, `Registration.js`, `Exam.js`, `AuditLog.js`):**
   - Tuned `connectDB()` (`maxPoolSize: 50`, `maxIdleTimeMS: 45000`, `family: 4`, `compressors: ['zlib']`).
   - Added targeted indexes for user/token/company/candidate lookups (`User`: `companyId+createdAt`, `role+status+createdAt`, sparse `verificationTokenHash` & `resetTokenHash`; `Company`: `status+createdAt`, `ownerUserId`; `Registration`: `candidateId+createdAt`; `Exam`: `companyId+createdAt`, `status+createdAt`; `AuditLog`: `actorId+at`, `action+at`).
   - Optimized `gzipMiddleware` with `Z_BEST_SPEED` (`level: 1`).
4. **Dashboard, Exam Resume & Frontend Eliminated Calls (`adminController.js`, `attemptController.js`, `AuthContext.jsx`, `api.js`, `HRDashboard.jsx`, `CandidateDashboard.jsx`):**
   - Collapsed `adminController.overview` from 10 separate `countDocuments` calls into 4 grouped `$group` aggregations + `User.countDocuments({})` with an `8s` TTL cache (invalidated on company status updates).
   - Reused `loadExamAndQuestionsCached` in `attemptController.getSession`.
   - Eliminated wasted `/api/auth/me` + `/api/auth/refresh` `401` round-trips on logged-out public visits (`AuthContext.jsx` + `api.js` `hasAuthHint()`).
   - Removed immediate duplicate `/exams` refetch in `HRDashboard.jsx` and enabled `ttlMs: 10000` SWR caching in `CandidateDashboard.jsx`.

---

## 4. Before-vs-After Measured Results (Local Node 22 -> MongoDB Atlas)

| Metric | Before | After | Change |
|---|---|---|---|
| Warm Login (`POST /api/auth/login`, 1 user) | `338.24 ms` | **`157.98 ms`** (`db: 74.9ms, bcrypt: 76.0ms, jwt: 0.9ms`) | **-53.3% (under 500 ms target)** |
| Concurrent Login (`50` users, `login50`) p50 / p95 / RPS | `1,082.1 ms` / `1,787.0 ms` / `25.93 RPS` | **`555.4 ms` / `991.0 ms` / `48.73 RPS`** | **+87.9% RPS, -44.5% p95** |
| `/api/auth/me` (`10` concurrent) p95 / RPS | `37.48 ms` / `285.2 RPS` | **`13.14 ms` / `842.7 RPS`** | **2.95x RPS (under 200 ms target)** |
| `/api/auth/me` (`50` concurrent) p95 / RPS | `227.16 ms` / `200.8 RPS` | **`46.41 ms` / `982.8 RPS`** | **4.89x faster p95 (under 200 ms target)** |
| `/api/auth/me` (`100` concurrent) p95 / RPS | `334.85 ms` / `269.0 RPS` | **`100.58 ms` / `927.5 RPS`** | **3.33x faster p95 (under 200 ms target)** |
| `/api/auth/me` (`500` concurrent raw burst) p95 / RPS | `1,440.4 ms` / `309.2 RPS` (`208` client SYN drops) | **`363.07 ms` / `1,239.2 RPS`** (`208` client SYN drops) | **4.01x RPS** |
| `GET /api/admin/overview` (single) | `303.5 ms` | **`63.1 ms`** | **4.81x faster (under 500 ms target)** |
| `GET /api/admin/overview` (`10` concurrent) p95 / RPS | `1,117.19 ms` / `8.94 RPS` | **`9.73 ms` / `919.36 RPS`** | **114x faster p95 (under 500 ms target)** |
| `GET /api/admin/users` (single) | `112.44 ms` | **`79.51 ms`** | **-29.3% (under 500 ms target)** |

---

## 5. Remaining Infrastructure / Hosting Bottlenecks (Paid Tier Required)

1. **Render Free-Tier Cold Starts (`13,023 ms` measured on `/api/health`):**  
   Code optimizations cannot prevent Render from suspending idle free instances. Upgrade Render `examguard-ir5l` to an always-on instance (**Starter / Standard**) before live examinations.
2. **Region Alignment & Multi-Worker Cluster (`REDIS_URL`):**  
   Keep Render backend and MongoDB Atlas in the same region (e.g. Singapore/Mumbai or US-East/Oregon depending on candidate geography) to minimize `db_login` RTT (~75–130ms observed from local client to Atlas), and provision `REDIS_URL` if running multi-worker (`npm run start:cluster`) for distributed SSE + queues.
3. **Frontend Production Bundle Note:**  
   Eager `main.*.js` is `124.47 kB` gzip (`craco build`), while heavy modules (`@vladmandic/face-api` `324.8 kB` gzip and `recharts` `109.48 kB` gzip) already load lazily on `/run` and `/results`. Unused `bcryptjs` can optionally be removed from `backend/package.json` on your next dependency cleanup.

