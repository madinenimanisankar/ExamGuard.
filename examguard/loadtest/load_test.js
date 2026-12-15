#!/usr/bin/env node
/**
 * ExamGuard Progressive Load Testing Harness (Zero external dependencies)
 * Usage:
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 100
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 1000 --concurrency 100
 *   node loadtest/load_test.js --url http://localhost:5000 --scenario full --stage 200 --concurrency 20 --email cand@example.com --password Pass@123
 */
const fs = require('fs');
const http = require('http');
const https = require('https');

function loadAccountsPool(filePath, fallbackEmail, fallbackPassword) {
  if (!filePath) {
    return fallbackEmail && fallbackPassword ? [{ email: fallbackEmail, password: fallbackPassword }] : [];
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed.accounts || [];
    return list.filter((a) => a?.email && a?.password);
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !/^email\s*,/i.test(line))
    .map((line) => {
      const [email, ...rest] = line.split(',');
      return { email: String(email || '').trim(), password: rest.join(',').trim() };
    })
    .filter((a) => a.email && a.password);
}

function parseArgs(argv) {
  const out = {
    url: 'http://localhost:5000',
    users: 100,
    concurrency: 50,
    endpoint: '/api/health',
    scenario: 'http',
    email: process.env.LOADTEST_EMAIL || '',
    password: process.env.LOADTEST_PASSWORD || '',
    accountsFile: process.env.LOADTEST_ACCOUNTS_FILE || '',
    submit: false,
    timeoutMs: 8000,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) out.url = argv[++i];
    else if ((a === '--stage' || a === '--users') && argv[i + 1]) out.users = Math.max(1, parseInt(argv[++i], 10) || 100);
    else if (a === '--concurrency' && argv[i + 1]) out.concurrency = Math.max(1, parseInt(argv[++i], 10) || 50);
    else if (a === '--endpoint' && argv[i + 1]) out.endpoint = argv[++i];
    else if (a === '--scenario' && argv[i + 1]) out.scenario = argv[++i];
    else if (a === '--email' && argv[i + 1]) out.email = argv[++i];
    else if (a === '--password' && argv[i + 1]) out.password = argv[++i];
    else if (a === '--accounts' && argv[i + 1]) out.accountsFile = argv[++i];
    else if (a === '--submit') out.submit = true;
    else if (a === '--timeout' && argv[i + 1]) out.timeoutMs = Math.max(500, parseInt(argv[++i], 10) || 8000);
    else if (a.startsWith('--users=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--stage=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--url=')) out.url = a.split('=')[1];
    else if (a.startsWith('--concurrency=')) out.concurrency = Math.max(1, parseInt(a.split('=')[1], 10) || 50);
    else if (a.startsWith('--endpoint=')) out.endpoint = a.split('=')[1];
    else if (a.startsWith('--scenario=')) out.scenario = a.split('=')[1];
    else if (a.startsWith('--email=')) out.email = a.split('=')[1];
    else if (a.startsWith('--password=')) out.password = a.split('=')[1];
    else if (a.startsWith('--accounts=')) out.accountsFile = a.split('=')[1];
  }
  out.concurrency = Math.min(out.concurrency, out.users);
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function makeRequest(targetUrl, agent, timeoutMs, { method = 'GET', headers = {}, body = null } = {}) {
  const lib = targetUrl.protocol === 'https:' ? https : http;
  const start = process.hrtime.bigint();
  const payload = body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
  const reqHeaders = { ...headers };
  if (payload != null) {
    reqHeaders['Content-Type'] = 'application/json';
    reqHeaders['Content-Length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve) => {
    const req = lib.request(
      targetUrl,
      { method, agent, headers: reqHeaders, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const ms = Number(process.hrtime.bigint() - start) / 1e6;
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 400, ms, json, headers: res.headers });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('ETIMEDOUT')));
    req.on('error', (err) => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ status: err.code || err.message || 'ERR', ok: false, ms, json: null });
    });
    if (payload != null) req.write(payload);
    req.end();
  });
}

async function runFullScenario(opts, agent) {
  const accounts = loadAccountsPool(opts.accountsFile, opts.email, opts.password);
  if (accounts.length === 0) {
    throw new Error('--scenario full requires --accounts <file> or --email + --password (or LOADTEST_* env vars)');
  }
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
      const acct = accounts[idx % accounts.length];
      const flowStart = Date.now();
      const loginRes = await makeRequest(new URL('/api/auth/login', opts.url), agent, opts.timeoutMs, {
        method: 'POST',
        body: { email: acct.email, password: acct.password },
      });
      if (!loginRes.ok) {
        statusCounts[`login_${loginRes.status}`] = (statusCounts[`login_${loginRes.status}`] || 0) + 1;
        errors += 1;
        completed += 1;
        latencies.push(Date.now() - flowStart);
        continue;
      }
      const setCookies = Array.isArray(loginRes.headers['set-cookie']) ? loginRes.headers['set-cookie'] : [];
      const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
      const authHeaders = cookieHeader ? { Cookie: cookieHeader } : {};

      const myRes = await makeRequest(new URL('/api/attempts/my', opts.url), agent, opts.timeoutMs, { headers: authHeaders });
      const reg = myRes.json?.registrations?.[0];
      if (!reg?.exam?.id) {
        statusCounts[`regs_${myRes.status}`] = (statusCounts[`regs_${myRes.status}`] || 0) + 1;
        completed += 1;
        latencies.push(Date.now() - flowStart);
        continue;
      }
      const lockId = `lt-${idx}-${Date.now()}`;
      const startRes = await makeRequest(new URL(`/api/attempts/${reg.exam.id}/start`, opts.url), agent, opts.timeoutMs, {
        method: 'POST',
        headers: { ...authHeaders, 'X-Exam-Client-Id': lockId },
        body: { clientLockId: lockId },
      });
      statusCounts[`start_${startRes.status}`] = (statusCounts[`start_${startRes.status}`] || 0) + 1;

      const sid = startRes.json?.session?.id;
      const qid = startRes.json?.questions?.[0]?.id;
      if (startRes.ok && sid && qid) {
        await makeRequest(new URL(`/api/attempts/session/${sid}/answers`, opts.url), agent, opts.timeoutMs, {
          method: 'PUT',
          headers: { ...authHeaders, 'X-Exam-Client-Id': lockId },
          body: { questionId: qid, answer: { selected: 0 } },
        });
        await makeRequest(new URL('/api/security/events/batch', opts.url), agent, opts.timeoutMs, {
          method: 'POST',
          headers: authHeaders,
          body: { sessionId: sid, events: [{ type: 'tab_hidden', occurredAt: new Date().toISOString() }] },
        });
        if (opts.submit) {
          const subRes = await makeRequest(new URL(`/api/attempts/session/${sid}/submit`, opts.url), agent, opts.timeoutMs, {
            method: 'POST',
            headers: { ...authHeaders, 'X-Exam-Client-Id': lockId },
            body: {},
          });
          statusCounts[`submit_${subRes.status}`] = (statusCounts[`submit_${subRes.status}`] || 0) + 1;
        }
      }
      completed += 1;
      latencies.push(Date.now() - flowStart);
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  const elapsedMs = Math.max(1, Date.now() - startedAt);
  latencies.sort((a, b) => a - b);
  return {
    scenario: 'full',
    target: `${opts.url} (login->regs->start->answer->events)`,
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
}

async function runLoadTest(opts) {
  const target = new URL(opts.endpoint, opts.url);
  const isHttps = target.protocol === 'https:';
  const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: opts.concurrency });

  if (opts.scenario === 'full') {
    try {
      return await runFullScenario(opts, agent);
    } finally {
      agent.destroy();
    }
  }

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
  return {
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
