const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { REGISTRY_VERSION, runFullScan } = require('./scanner');
const { evaluateReadiness, checkWindowsManagedPolicies } = require('./managedMode');
const { defaultWindowsInstallDir, installWindowsAt } = require('./setup-windows');

const AGENT_PORT = parseInt(process.env.AGENT_PORT || '47123', 10);
const AGENT_VERSION = '2.0.0';
const DEFAULT_HEARTBEAT_MS = 8000;
const DEFAULT_SCAN_MS = 5000;
const MAX_PENDING_QUEUE = 500;
const INSTANCE_ID = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex');

function getAgentDataDir() {
  if (process.platform === 'win32') return defaultWindowsInstallDir();
  return path.join(os.homedir(), '.examguard-agent');
}

const state = {
  instanceId: INSTANCE_ID,
  startedAt: new Date().toISOString(),
  token: null,
  apiUrl: null,
  prohibitedList: [],
  managedPolicy: {},
  connected: false,
  wasDisconnected: false,
  unexpectedRestart: false,
  previousInstanceId: null,
  lastHeartbeatAt: null,
  lastScanAt: null,
  lastFindings: [],
  lastSessionAssessments: [],
  lastError: null,
  clockSkewMs: 0,
  seq: 0,
  scanIntervalMs: DEFAULT_SCAN_MS,
  heartbeatIntervalMs: DEFAULT_HEARTBEAT_MS,
  pendingQueue: [],
};

let hbTimer = null;
let scanTimer = null;

function queueFilePath() {
  return path.join(getAgentDataDir(), 'pending-events.json');
}

function lifecycleFilePath() {
  return path.join(getAgentDataDir(), 'agent-lifecycle.json');
}

function loadPendingQueue() {
  try {
    const raw = fs.readFileSync(queueFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) state.pendingQueue = parsed.slice(-MAX_PENDING_QUEUE);
  } catch { /* ignore absent queue */ }
}

function savePendingQueue() {
  try {
    fs.mkdirSync(getAgentDataDir(), { recursive: true });
    fs.writeFileSync(queueFilePath(), JSON.stringify(state.pendingQueue.slice(-MAX_PENDING_QUEUE)), 'utf8');
  } catch { /* ignore disk write failures */ }
}

function enqueueOfflinePayload(payload) {
  state.pendingQueue.push(payload);
  if (state.pendingQueue.length > MAX_PENDING_QUEUE) {
    state.pendingQueue.splice(0, state.pendingQueue.length - MAX_PENDING_QUEUE);
  }
  savePendingQueue();
}

function initLifecycleTracking() {
  try {
    fs.mkdirSync(getAgentDataDir(), { recursive: true });
    if (fs.existsSync(lifecycleFilePath())) {
      const prev = JSON.parse(fs.readFileSync(lifecycleFilePath(), 'utf8') || '{}');
      if (prev && prev.cleanShutdown === false && prev.instanceId !== INSTANCE_ID) {
        state.unexpectedRestart = true;
        state.previousInstanceId = prev.instanceId || null;
      }
    }
    fs.writeFileSync(
      lifecycleFilePath(),
      JSON.stringify({ instanceId: INSTANCE_ID, startedAt: state.startedAt, cleanShutdown: false }),
      'utf8'
    );
  } catch { /* ignore */ }
}

function markCleanShutdown() {
  try {
    fs.mkdirSync(getAgentDataDir(), { recursive: true });
    fs.writeFileSync(
      lifecycleFilePath(),
      JSON.stringify({ instanceId: INSTANCE_ID, stoppedAt: new Date().toISOString(), cleanShutdown: true }),
      'utf8'
    );
  } catch { /* ignore */ }
}

function parseDeepLinkUri(raw) {
  if (!raw || typeof raw !== 'string' || !raw.toLowerCase().startsWith('examguard://')) return null;
  try {
    const parsed = new URL(raw);
    const token = parsed.searchParams.get('token') || '';
    const apiUrl = parsed.searchParams.get('api') || parsed.searchParams.get('apiUrl') || '';
    return { token, apiUrl, action: parsed.hostname || parsed.pathname.replace(/^\/+/, '') || 'pair' };
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('examguard://')) {
      const uri = parseDeepLinkUri(a);
      if (uri) {
        out.deepLinkAction = uri.action;
        if (uri.token) out.token = uri.token;
        if (uri.apiUrl) out.apiUrl = uri.apiUrl;
      }
    } else if (a === '--background' || a === '-b') out.background = true;
    else if (a === '--install' || a === '-i') out.install = true;
    else if (a === '--foreground' || a === '-f') out.foreground = true;
    else if (a === '--no-install') out.noInstall = true;
    else if (a.startsWith('--token=')) out.token = a.slice(8);
    else if (a === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (a.startsWith('--api=')) out.apiUrl = a.slice(6);
    else if (a === '--api' && argv[i + 1]) out.apiUrl = argv[++i];
  }
  return out;
}

function shouldAutoSelfInstall({
  args = {},
  platform = process.platform,
  isPackaged = Boolean(process.pkg),
  execPath = process.execPath,
  installDir = defaultWindowsInstallDir(),
}) {
  if (args.noInstall || args.foreground || args.background || args.token || args.deepLinkAction) return false;
  if (args.install) return true;
  if (!isPackaged || platform !== 'win32') return false;
  const currentDir = path.dirname(path.resolve(execPath)).toLowerCase();
  const targetDir = path.resolve(installDir).toLowerCase();
  return currentDir !== targetDir;
}

function hostFingerprint() {
  return crypto.createHash('sha256').update(`${os.hostname()}:${os.platform()}`).digest('hex').slice(0, 16);
}

async function postJson(url, token, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function getJson(url, token) {
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function fetchAgentConfig() {
  if (!state.token || !state.apiUrl) return;
  try {
    const cfg = await getJson(`${state.apiUrl}/api/agent/config`, state.token);
    if (Array.isArray(cfg.prohibitedList)) state.prohibitedList = cfg.prohibitedList;
    if (cfg.managedPolicy && typeof cfg.managedPolicy === 'object') state.managedPolicy = cfg.managedPolicy;
    if (Number.isFinite(Number(cfg.scanIntervalMs)) && Number(cfg.scanIntervalMs) >= 3000) {
      state.scanIntervalMs = Number(cfg.scanIntervalMs);
    }
    if (Number.isFinite(Number(cfg.heartbeatIntervalMs)) && Number(cfg.heartbeatIntervalMs) >= 4000) {
      state.heartbeatIntervalMs = Number(cfg.heartbeatIntervalMs);
    }
    if (cfg.serverNow) {
      state.clockSkewMs = new Date(cfg.serverNow).getTime() - Date.now();
    }
  } catch { /* keep defaults on older backends */ }
}

async function flushOfflineQueue() {
  if (!state.token || !state.apiUrl || state.pendingQueue.length === 0) return;
  while (state.pendingQueue.length > 0) {
    const nextItem = state.pendingQueue[0];
    try {
      await postJson(`${state.apiUrl}/api/agent/security-events`, state.token, nextItem);
      state.pendingQueue.shift();
      savePendingQueue();
    } catch (err) {
      if (err.status === 404) {
        // Fallback for legacy backend endpoints
        try {
          await postJson(`${state.apiUrl}/api/agent/telemetry`, state.token, nextItem);
          state.pendingQueue.shift();
          savePendingQueue();
          continue;
        } catch { /* keep in queue */ }
      }
      if (err.status === 401 || err.status === 409) {
        state.pendingQueue = [];
        savePendingQueue();
      }
      break;
    }
  }
}

async function sendHeartbeat() {
  if (!state.token || !state.apiUrl) return;
  try {
    const wasDown = state.wasDisconnected;
    const resp = await postJson(`${state.apiUrl}/api/agent/heartbeat`, state.token, {
      platform: os.platform(),
      arch: os.arch(),
      agentVersion: AGENT_VERSION,
      registryVersion: REGISTRY_VERSION,
      hostnameHash: hostFingerprint(),
      instanceId: state.instanceId,
      seq: state.seq,
      unexpectedRestart: state.unexpectedRestart,
      previousInstanceId: state.previousInstanceId,
      pendingQueueCount: state.pendingQueue.length,
      clientNow: new Date().toISOString(),
    });
    state.connected = true;
    state.wasDisconnected = false;
    state.lastHeartbeatAt = new Date().toISOString();
    state.lastError = null;
    if (resp.serverNow) {
      state.clockSkewMs = new Date(resp.serverNow).getTime() - Date.now();
    }
    if (Array.isArray(resp.prohibitedList)) state.prohibitedList = resp.prohibitedList;
    if (wasDown) {
      await sendAgentEventBatch({
        lifecycleEvents: [{ type: 'network_recovered', detail: 'Companion Agent reconnected to backend' }],
      });
    }
    if (state.unexpectedRestart) {
      const prevId = state.previousInstanceId;
      state.unexpectedRestart = false;
      state.previousInstanceId = null;
      await sendAgentEventBatch({
        lifecycleEvents: [{
          type: 'agent_restarted',
          detail: `Companion Agent restarted unexpectedly (previous instance ${prevId || 'unknown'})`,
        }],
      });
    }
    await flushOfflineQueue();
  } catch (err) {
    state.connected = false;
    state.wasDisconnected = true;
    state.lastError = err.message;
    if (err.status === 401 || err.status === 409) {
      console.log(`[agent] Exam session ended or revoked (${err.message}). Waiting for new pairing.`);
      stopLoops();
      state.token = null;
    }
  }
}

async function sendAgentEventBatch({ findings = [], sessionAssessments = [], lifecycleEvents = [] }) {
  if (!state.token || !state.apiUrl) return;
  if (findings.length === 0 && sessionAssessments.length === 0 && lifecycleEvents.length === 0) return;

  state.seq += 1;
  const payload = {
    eventId: `${state.instanceId}:${state.seq}:${Date.now()}`,
    instanceId: state.instanceId,
    seq: state.seq,
    agentVersion: AGENT_VERSION,
    registryVersion: REGISTRY_VERSION,
    observedAt: new Date().toISOString(),
    findings,
    sessionAssessments,
    lifecycleEvents,
  };

  try {
    await postJson(`${state.apiUrl}/api/agent/security-events`, state.token, payload);
  } catch (err) {
    if (err.status === 404 && findings.length > 0) {
      try {
        await postJson(`${state.apiUrl}/api/agent/telemetry`, state.token, payload);
        return;
      } catch (e2) {
        enqueueOfflinePayload(payload);
        throw e2;
      }
    }
    if (err.status !== 401 && err.status !== 409) {
      enqueueOfflinePayload(payload);
    }
    throw err;
  }
}

async function scanAndReport() {
  if (!state.token || !state.apiUrl) return;
  try {
    const scanOut = await runFullScan({ prohibitedList: state.prohibitedList });
    state.lastScanAt = new Date().toISOString();
    state.lastFindings = scanOut.findings || [];
    state.lastSessionAssessments = scanOut.sessionAssessments || [];
    if (state.lastFindings.length > 0) {
      console.log(`[agent] Detected ${state.lastFindings.length} indicator(s):`, state.lastFindings.map((f) => f.processName).join(', '));
      await sendAgentEventBatch({
        findings: state.lastFindings,
        sessionAssessments: state.lastSessionAssessments,
      });
    }
  } catch (err) {
    state.lastError = err.message;
    console.warn('[agent] Telemetry post failed (queued safely if offline):', err.message);
  }
}

function stopLoops() {
  if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
  if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
}

async function pairSession({ token, apiUrl }) {
  stopLoops();
  const cleanApi = String(apiUrl || 'http://localhost:5000').replace(/\/+$/, '').replace(/\/api$/, '');
  state.token = String(token || '').trim();
  state.apiUrl = cleanApi;
  state.lastError = null;
  await fetchAgentConfig();
  await sendHeartbeat();
  if (!state.connected) {
    throw new Error(state.lastError || 'Could not reach ExamGuard backend');
  }
  await scanAndReport();
  hbTimer = setInterval(sendHeartbeat, state.heartbeatIntervalMs);
  scanTimer = setInterval(scanAndReport, state.scanIntervalMs);
  console.log(`[agent] Paired successfully with ${cleanApi}`);
}

function statusPageHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>ExamGuard Companion Agent</title>
<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;color:#0f172a}
input,button{width:100%;padding:10px;margin:6px 0;box-sizing:border-box;border-radius:8px;border:1px solid #cbd5e1}
button{background:#0b1220;color:#fff;font-weight:600;cursor:pointer;border:none}
.box{border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin-top:16px}</style></head>
<body><h2>ExamGuard Desktop Companion Agent v${AGENT_VERSION}</h2>
<div class="box">
  <p><strong>Status:</strong> ${state.connected ? 'Connected & Monitoring' : 'Waiting for Exam Session'}</p>
  <p><strong>OS:</strong> ${os.platform()} (${os.arch()})</p>
  <p><strong>Last Heartbeat:</strong> ${state.lastHeartbeatAt || '—'}</p>
  <p><strong>Last Scan Indicators:</strong> ${state.lastFindings.length ? state.lastFindings.map((f) => f.processName).join(', ') : 'None detected'}</p>
  ${state.lastError ? `<p style="color:#b91c1c"><strong>Error:</strong> ${state.lastError}</p>` : ''}
</div>
<form class="box" onsubmit="event.preventDefault();fetch('/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apiUrl:api.value,token:tok.value})}).then(()=>location.reload()).catch(e=>alert(e))">
  <h3>Manual Session Pairing</h3>
  <input id="api" placeholder="Backend URL (e.g. http://localhost:5000)" value="${state.apiUrl || 'http://localhost:5000'}" required />
  <input id="tok" placeholder="Paste Agent Pairing Token from ExamRunner" required />
  <button type="submit">Connect Agent</button>
</form></body></html>`;
}

async function forwardPairToRunningAgent({ token, apiUrl }) {
  const res = await fetch(`http://127.0.0.1:${AGENT_PORT}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, apiUrl: apiUrl || 'http://localhost:5000' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function isAllowedBridgeOrigin(origin, pairedApiUrl = '') {
  if (!origin) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
    return true;
  }
  if (parsed.protocol === 'https:' && /^examguard[a-z0-9-]*\.vercel\.app$/i.test(host)) {
    return true;
  }
  const extra = String(process.env.AGENT_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extra.some((allowed) => origin.toLowerCase() === allowed || host === allowed.replace(/^https?:\/\//, '').split('/')[0])) {
    return true;
  }
  if (pairedApiUrl) {
    try {
      const apiOrigin = new URL(pairedApiUrl).origin.toLowerCase();
      if (origin.toLowerCase() === apiOrigin) return true;
    } catch { /* ignore */ }
  }
  return false;
}

function startBridgeServer(onBusy) {
  const srv = http.createServer((req, res) => {
    const reqOrigin = req.headers.origin || '';
    const originAllowed = isAllowedBridgeOrigin(reqOrigin, state.apiUrl);
    if (reqOrigin && !originAllowed) {
      res.writeHead(403, { 'Content-Type': 'application/json', Vary: 'Origin' });
      res.end(JSON.stringify({ error: 'Origin not allowed by ExamGuard Companion Agent' }));
      return;
    }
    if (reqOrigin) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        version: AGENT_VERSION,
        registryVersion: REGISTRY_VERSION,
        instanceId: state.instanceId,
        platform: os.platform(),
        connected: state.connected,
        lastHeartbeatAt: state.lastHeartbeatAt,
        lastScanAt: state.lastScanAt,
        findingsCount: state.lastFindings.length,
        pendingQueueCount: state.pendingQueue.length,
        clockSkewMs: state.clockSkewMs,
      }));
      return;
    }
    if (req.method === 'GET' && req.url === '/readiness') {
      (async () => {
        try {
          const [scanOut, policies] = await Promise.all([
            runFullScan({ prohibitedList: state.prohibitedList }),
            checkWindowsManagedPolicies(),
          ]);
          const readiness = evaluateReadiness({
            findings: scanOut.findings,
            sessionState: scanOut.sessionAssessments,
            managedPolicy: state.managedPolicy,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, version: AGENT_VERSION, registryVersion: REGISTRY_VERSION, policies, ...readiness }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      })();
      return;
    }
    if (req.method === 'POST' && req.url === '/pair') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 32768) req.destroy(); });
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(body || '{}');
          if (!parsed.token) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Pairing token is required' }));
            return;
          }
          await pairSession(parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, connected: state.connected }));
        } catch (err) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/unpair') {
      stopLoops();
      state.token = null;
      state.connected = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/shutdown') {
      // Only permit direct local CLI / upgrade callers (no browser Origin header)
      if (reqOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Browser pages cannot shut down the agent' }));
        return;
      }
      stopLoops();
      markCleanShutdown();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, shuttingDown: true }));
      setTimeout(() => {
        try { srv.close(); } catch { /* ignore */ }
        process.exit(0);
      }, 100);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(statusPageHtml());
  });

  srv.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && typeof onBusy === 'function') {
      onBusy(err);
      return;
    }
    throw err;
  });

  srv.listen(AGENT_PORT, '127.0.0.1', () => {
    console.log(`[agent] ExamGuard Companion Agent v${AGENT_VERSION} listening on http://127.0.0.1:${AGENT_PORT}`);
  });
  return srv;
}

async function waitForLocalAgent(timeoutMs = 3500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${AGENT_PORT}/health`);
      if (resp.ok) return true;
    } catch { /* retry until listening */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function runSelfInstallIfNeeded(args) {
  const installDir = defaultWindowsInstallDir();
  if (!shouldAutoSelfInstall({ args, installDir })) return false;
  if (process.platform === 'win32') {
    try {
      const exeSourcePath = process.pkg ? process.execPath : null;
      installWindowsAt({ installDir, exeSourcePath, nodePath: process.execPath, spawnBackground: true });
      return true;
    } catch (e) {
      console.warn('[agent] Self-install skipped, running directly in foreground:', e.message);
      return false;
    }
  }
  return false;
}

if (require.main === module) {
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    if (runSelfInstallIfNeeded(args)) {
      const ready = await waitForLocalAgent(4000);
      if (ready) {
        console.log(`\n[agent] ExamGuard Companion Agent is installed and running on http://127.0.0.1:${AGENT_PORT}`);
        console.log('[agent] You can return to your browser now — the exam screen will auto-connect.');
        setTimeout(() => process.exit(0), 1800);
        return;
      }
      console.log('[agent] Background launch took longer than expected; continuing in this window.');
    }

    initLifecycleTracking();
    loadPendingQueue();
    process.on('SIGINT', () => { markCleanShutdown(); process.exit(0); });
    process.on('SIGTERM', () => { markCleanShutdown(); process.exit(0); });

    startBridgeServer(async () => {
      markCleanShutdown();
      if (args.token) {
        try {
          await forwardPairToRunningAgent({ token: args.token, apiUrl: args.apiUrl });
          console.log('[agent] Forwarded pairing token to running background agent.');
          process.exit(0);
        } catch (e) {
          console.error('[agent] Running agent rejected pairing:', e.message);
          process.exit(1);
        }
      }
      console.log(`[agent] Background instance already running on http://127.0.0.1:${AGENT_PORT}`);
      process.exit(0);
    });
    if (args.token) {
      pairSession({ token: args.token, apiUrl: args.apiUrl || 'http://localhost:5000' }).catch((e) => {
        console.error('[agent] Initial pairing failed:', e.message);
      });
    }
  })();
}

module.exports = {
  AGENT_VERSION,
  parseArgs,
  parseDeepLinkUri,
  isAllowedBridgeOrigin,
  shouldAutoSelfInstall,
  enqueueOfflinePayload,
  pairSession,
  stopLoops,
  startBridgeServer,
  forwardPairToRunningAgent,
};
