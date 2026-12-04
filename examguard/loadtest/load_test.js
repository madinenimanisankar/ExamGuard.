#!/usr/bin/env node
/**
 * ExamGuard Progressive Load Testing Harness (Zero external dependencies)
 * Usage:
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 100
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 1000 --concurrency 100
 *   node loadtest/load_test.js --url http://localhost:5000 --users 5000 --endpoint /api/health
 */
const http = require('http');
const https = require('https');

function parseArgs(argv) {
  const out = { url: 'http://localhost:5000', users: 100, concurrency: 50, endpoint: '/api/health', timeoutMs: 8000 };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) out.url = argv[++i];
    else if ((a === '--stage' || a === '--users') && argv[i + 1]) out.users = Math.max(1, parseInt(argv[++i], 10) || 100);
    else if (a === '--concurrency' && argv[i + 1]) out.concurrency = Math.max(1, parseInt(argv[++i], 10) || 50);
    else if (a === '--endpoint' && argv[i + 1]) out.endpoint = argv[++i];
    else if (a === '--timeout' && argv[i + 1]) out.timeoutMs = Math.max(500, parseInt(argv[++i], 10) || 8000);
    else if (a.startsWith('--users=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--stage=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--url=')) out.url = a.split('=')[1];
    else if (a.startsWith('--concurrency=')) out.concurrency = Math.max(1, parseInt(a.split('=')[1], 10) || 50);
    else if (a.startsWith('--endpoint=')) out.endpoint = a.split('=')[1];
  }
  out.concurrency = Math.min(out.concurrency, out.users);
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function makeRequest(targetUrl, agent, timeoutMs) {
  const lib = targetUrl.protocol === 'https:' ? https : http;
  const start = process.hrtime.bigint();
  return new Promise((resolve) => {
    const req = lib.request(
      targetUrl,
      { method: 'GET', agent, timeout: timeoutMs },
      (res) => {
        res.on('data', () => {});
        res.on('end', () => {
          const ms = Number(process.hrtime.bigint() - start) / 1e6;
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 400, ms });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('ETIMEDOUT'));
    });
    req.on('error', (err) => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ status: err.code || err.message || 'ERR', ok: false, ms });
    });
    req.end();
  });
}

async function runLoadTest(opts) {
  const target = new URL(opts.endpoint, opts.url);
  const isHttps = target.protocol === 'https:';
  const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: opts.concurrency });

  const latencies = [];
  const statusCounts = {};
  let completed = 0;
  let errors = 0;
  let nextIdx = 0;

  const startedAt = Date.now();
  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= opts.users) break;
      const r = await makeRequest(target, agent, opts.timeoutMs);
      latencies.push(r.ms);
      statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
      completed += 1;
      if (!r.ok) errors += 1;
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  const elapsedMs = Math.max(1, Date.now() - startedAt);
  agent.destroy();

  latencies.sort((a, b) => a - b);
  const report = {
    target: target.toString(),
    totalRequests: opts.users,
    concurrency: opts.concurrency,
    elapsedMs,
    throughputRps: Math.round((completed / (elapsedMs / 1000)) * 100) / 100,
    errorCount: errors,
    errorRatePct: Math.round((errors / Math.max(1, completed)) * 10000) / 100,
    latencyMs: {
      min: Math.round((latencies[0] || 0) * 100) / 100,
      p50: Math.round(percentile(latencies, 50) * 100) / 100,
      p95: Math.round(percentile(latencies, 95) * 100) / 100,
      p99: Math.round(percentile(latencies, 99) * 100) / 100,
      max: Math.round((latencies[latencies.length - 1] || 0) * 100) / 100,
    },
    statusCounts,
  };
  return report;
}

if (require.main === module) {
  const opts = parseArgs(process.argv);
  runLoadTest(opts)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.errorRatePct > 5 ? 1 : 0);
    })
    .catch((err) => {
      console.error('Load test failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runLoadTest, parseArgs };
