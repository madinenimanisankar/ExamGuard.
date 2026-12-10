# ExamGuard Progressive Load Testing

Zero-dependency Node HTTP/HTTPS load-testing utility for verifying local or authorized staging deployments across progressive stages (`100`, `500`, `1,000`, `5,000`, `10,000` requests/virtual users) and stateful candidate flows (`--scenario full`).

> **Safety notice:** Run only against your local server (`http://localhost:5000`) or your own authorized staging environment.

## Usage

```bash
# Stage 1: 100 virtual users
node loadtest/load_test.js --url http://localhost:5000 --stage 100 --concurrency 25

# Stage 2: 500 virtual users
node loadtest/load_test.js --url http://localhost:5000 --stage 500 --concurrency 50

# Stage 3: 1,000 virtual users
node loadtest/load_test.js --url http://localhost:5000 --stage 1000 --concurrency 100

# Stage 4: 5,000 virtual users (recommended with Cluster + Redis enabled)
node loadtest/load_test.js --url http://localhost:5000 --stage 5000 --concurrency 200 --endpoint /api/ready

# Stage 5: 10,000 virtual users (recommended across multi-instance deployment + MongoDB Atlas + Redis)
node loadtest/load_test.js --url http://localhost:5000 --stage 10000 --concurrency 250 --endpoint /api/ready

# Stateful Exam Flow (login -> /attempts/my -> start -> save answer -> security events batch [+ optional --submit])
node loadtest/load_test.js --url http://localhost:5000 --scenario full --stage 100 --concurrency 20 --email candidate@example.com --password YourPassword
```

## Measured Metrics
- `throughputRps`: Completed HTTP requests / workflows per second
- `errorCount` / `errorRatePct`: Non-2xx/3xx or timeout failures
- `latencyMs`: `min`, `p50`, `p95`, `p99`, `max` in milliseconds
- `statusCounts`: Breakdown of returned HTTP status codes (e.g. `200`, `start_200`, `submit_200`)
