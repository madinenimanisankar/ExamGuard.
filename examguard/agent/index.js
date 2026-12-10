const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { runOsScan } = require('./scanner');
const { defaultWindowsInstallDir, installWindowsAt } = require('./setup-windows');

const AGENT_PORT = parseInt(process.env.AGENT_PORT || '47123', 10);
const AGENT_VERSION = '1.0.0';
const HEARTBEAT_MS = 8000;
const SCAN_MS = 5000;

let state = {
  token: null,
  apiUrl: null,
  prohibitedList: [],
  connected: false,
  lastHeartbeatAt: null,
  lastScanAt: null,
  lastFindings: [],
  lastError: null,
};

let hbTimer = null;
let scanTimer = null;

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

async function sendHeartbeat() {
  if (!state.token || !state.apiUrl) return;
  try {
    const resp = await postJson(`${state.apiUrl}/api/agent/heartbeat`, state.token, {
      platform: os.platform(),
      arch: os.arch(),
      agentVersion: AGENT_VERSION,
      hostnameHash: hostFingerprint(),
    });
    state.connected = true;
    state.lastHeartbeatAt = new Date().toISOString();
    state.lastError = null;
    if (Array.isArray(resp.prohibitedList)) state.prohibitedList = resp.prohibitedList;
  } catch (err) {
    state.connected = false;
    state.lastError = err.message;
    if (err.status === 401 || err.status === 409) {
      console.log(`[agent] Exam session ended or revoked (${err.message}). Waiting for new pairing.`);
      stopLoops();
      state.token = null;
    }
  }
}

async function scanAndReport() {
  if (!state.token || !state.apiUrl) return;
  try {
    const findings = await runOsScan({ prohibitedList: state.prohibitedList });
    state.lastScanAt = new Date().toISOString();
    state.lastFindings = findings;
    if (findings.length > 0) {
      console.log(`[agent] Detected ${findings.length} indicator(s):`, findings.map((f) => f.processName).join(', '));
      await postJson(`${state.apiUrl}/api/agent/telemetry`, state.token, { findings });
    }
  } catch (err) {
    state.lastError = err.message;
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
  await sendHeartbeat();
  if (!state.connected) {
    throw new Error(state.lastError || 'Could not reach ExamGuard backend');
  }
  await scanAndReport();
  hbTimer = setInterval(sendHeartbeat, HEARTBEAT_MS);
  scanTimer = setInterval(scanAndReport, SCAN_MS);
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

function startBridgeServer(onBusy) {
  const srv = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Vary', 'Origin');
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
        platform: os.platform(),
        connected: state.connected,
        lastHeartbeatAt: state.lastHeartbeatAt,
        lastScanAt: state.lastScanAt,
        findingsCount: state.lastFindings.length,
      }));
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

    startBridgeServer(async () => {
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
  parseArgs,
  parseDeepLinkUri,
  shouldAutoSelfInstall,
  pairSession,
  stopLoops,
  startBridgeServer,
  forwardPairToRunningAgent,
};
