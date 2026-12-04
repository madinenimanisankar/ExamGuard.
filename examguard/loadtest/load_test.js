#!/usr/bin/env node
/**
 * ExamGuard Progressive Load Testing Harness (Zero external dependencies)
 * Usage:
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 100
 *   node loadtest/load_test.js --url http://localhost:5000 --stage 5000 --endpoint /api/ready
 *   node loadtest/load_test.js --url http://localhost:5000 --scenario full --users 100 --concurrency 20 --email cand@examguard.test --password Candidate@123
 */
const http = require('http');
const https = require('https');

function parseArgs(argv) {
  const out = {
    url: 'http://localhost:5000',
    users: 100,
    concurrency: 50,
    endpoint: '/api/health',
    scenario: 'endpoint', // endpoint | full
    email: process.env.LOADTEST_EMAIL || '',
    password: process.env.LOADTEST_PASSWORD || '',
    examId: process.env.LOADTEST_EXAM_ID || '',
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
    else if (a === '--examId' && argv[i + 1]) out.examId = argv[++i];
    else if (a === '--submit') out.submit = true;
    else if (a === '--timeout' && argv[i + 1]) out.timeoutMs = Math.max(500, parseInt(argv[++i], 10) || 8000);
    else if (a.startsWith('--users=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--stage=')) out.users = Math.max(1, parseInt(a.split('=')[1], 10) || 100);
    else if (a.startsWith('--url=')) out.url = a.split('=')[1];
    else if (a.startsWith('--concurrency=')) out.concurrency = Math.max(1, parseInt(a.split('=')[1], 10) || 50);
    else if (a.startsWith('--endpoint=')) out.endpoint = a.split('=')[1];
    else if (a.startsWith('--scenario=')) out.scenario = a.split('=')[1];
  }
  out.concurrency = Math.min(out.concurrency, out.users);
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function httpJson(targetUrl, { method = 'GET', body = null, cookies = '', headers = {}, agent, timeoutMs = 8000 }) {
  const lib = targetUrl.protocol === 'https:' ? https : http;
  const start = process.hrtime.bigint();
  const rawBody = body != null ? JSON.stringify(body) : null;
  const reqHeaders = { ...headers };
  if (cookies) reqHeaders.Cookie = cookies;
  if (rawBody) {
    reqHeaders['Content-Type'] = 'application/json';
    reqHeaders['Content-Length'] = Buffer.byteLength(rawBody);
  }
  return new Promise((resolve) => {
    const req = lib.request(targetUrl, { method, headers: reqHeaders, agent, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
        const setCookies = Array.isArray(res.headers['set-cookie'])
          ? res.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ')
          : '';
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 400,
          ms,
          json,
          setCookies,
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error('ETIMEDOUT')));
    req.on('error', (err) => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ status: err.code || err.message || 'ERR', ok: false, ms, json: null, setCookies: '' });
    });
    if (rawBody) req.write(rawBody);
    req.end();
  });
}

async function runStatefulUser(opts, agent) {
  const start = process.hrtime.bigint();
  const base = opts.url;
  const loginRes = await httpJson(new URL('/api/auth/login', base), {
    method: 'POST',
    body: { email: opts.email, password: opts.password },
    agent,
    timeoutMs: opts.timeoutMs,
  });
  if (!loginRes.ok || !loginRes.setCookies) {
    return { status: `login_${loginRes.status}`, ok: false, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  }
  const cookies = loginRes.setCookies;

  const regRes = await httpJson(new URL('/api/attempts/my', base), { cookies, agent, timeoutMs: opts.timeoutMs });
  if (!regRes.ok) {
    return { status: `regs_${regRes.status}`, ok: false, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  }

  const targetExamId = opts.examId || regRes.json?.registrations?.[0]?.exam?.id;
  if (!targetExamId) {
    return { status: 200, ok: true, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  }

  const startRes = await httpJson(new URL(`/api/attempts/${targetExamId}/start`, base), {
    method: 'POST',
    body: { clientLockId: `lt-${Math.random().toString(36).slice(2, 10)}` },
    cookies,
    agent,
    timeoutMs: opts.timeoutMs,
  });
  const sid = startRes.json?.session?.id;
  const q0 = startRes.json?.questions?.[0];
  if (!startRes.ok || !sid) {
    return { status: `start_${startRes.status}`, ok: startRes.status === 409, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  }

  if (q0) {
    const ans = q0.type === 'mcq' || q0.type === 'aptitude' ? { selected: 0 } : q0.type === 'coding' ? { language: 'javascript', code: 'console.log(0);' } : { text: 'load test response' };
    await httpJson(new URL(`/api/attempts/session/${sid}/answers`, base), {
      method: 'PUT',
      body: { questionId: q0.id, answer: ans },
      cookies,
      agent,
      timeoutMs: opts.timeoutMs,
    });
  }

  await httpJson(new URL('/api/security/events/batch', base), {
    method: 'POST',
    body: { sessionId: sid, events: [{ type: 'heartbeat', occurredAt: new Date().toISOString() }] },
    cookies,
    agent,
    timeoutMs: opts.timeoutMs,
  });

  if (opts.submit) {
    await httpJson(new URL(`/api/attempts/session/${sid}/submit`, base), {
      method: 'POST',
      body: {},
      cookies,
      agent,
      timeoutMs: opts.timeoutMs,
    });
  }

  return { status: 200, ok: true, ms: Number(process.hrtime.bigint() - start) / 1e6 };
}

async function runLoadTest(opts) {
  const target = new URL(opts.endpoint || '/api/health', opts.url);
  const isHttps = target.protocol === 'https:';
  const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: opts.concurrency });

  if (opts.scenario === 'full' && (!opts.email || !opts.password)) {
    agent.destroy();
    throw new Error('--scenario full requires --email and --password');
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
      const r =
        opts.scenario === 'full'
          ? await runStatefulUser(opts, agent)
          : await httpJson(target, { agent, timeoutMs: opts.timeoutMs });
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
    scenario: opts.scenario,
    target: opts.scenario === 'full' ? `${opts.url} (login->regs->start->answer->events)` : target.toString(),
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
