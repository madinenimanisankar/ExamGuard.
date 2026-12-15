const DEFAULT_REMOTE_DOMAINS = [
  'remotedesktop.google.com',
  'assist.zoho.com',
  'app.anydesk.com',
  'web.teamviewer.com',
  'resolve.goto.com',
  'gotoassist.com',
  'logmein123.com',
  'secure.logmeinrescue.com',
  'remotepc.com',
  'dwservice.net',
  'parsec.app',
  'guacamole',
];

const EXTENSION_VERSION = '2.0.0';

async function getConfig() {
  const data = await chrome.storage.local.get(['examActive', 'sessionId', 'apiUrl', 'authToken', 'domains']);
  return {
    examActive: Boolean(data.examActive),
    sessionId: data.sessionId || '',
    apiUrl: (data.apiUrl || '').replace(/\/+$/, ''),
    authToken: data.authToken || '',
    domains: Array.isArray(data.domains) && data.domains.length ? data.domains : DEFAULT_REMOTE_DOMAINS,
  };
}

function matchRemoteDomain(urlString, domains) {
  if (!urlString || (!urlString.startsWith('http://') && !urlString.startsWith('https://'))) return null;
  const lower = urlString.toLowerCase();
  return domains.find((d) => lower.includes(d.toLowerCase())) || null;
}

async function sendToBackend(cfg, path, body) {
  if (!cfg.examActive || !cfg.apiUrl || !cfg.authToken || !cfg.sessionId) return;
  try {
    await fetch(`${cfg.apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.authToken}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    /* ignore transient offline network failures */
  }
}

async function inspectTab(tab) {
  const cfg = await getConfig();
  if (!cfg.examActive || !tab?.url) return;
  const matched = matchRemoteDomain(tab.url, cfg.domains);
  if (!matched) return;
  await sendToBackend(cfg, '/api/security/extension/events', {
    sessionId: cfg.sessionId,
    domain: matched,
    urlHost: (() => {
      try { return new URL(tab.url).hostname; } catch { return matched; }
    })(),
    tabTitle: String(tab.title || '').slice(0, 120),
    occurredAt: new Date().toISOString(),
  });
}

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    inspectTab(tab);
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await inspectTab(tab);
  } catch { /* ignore closed tab */ }
});

chrome.alarms.create('examguard-ext-hb', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'examguard-ext-hb') return;
  const cfg = await getConfig();
  if (!cfg.examActive) return;
  await sendToBackend(cfg, '/api/security/extension/heartbeat', {
    sessionId: cfg.sessionId,
    extensionVersion: EXTENSION_VERSION,
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'EXAMGUARD_START_MONITOR') {
    chrome.storage.local.set({
      examActive: true,
      sessionId: msg.sessionId,
      apiUrl: msg.apiUrl,
      authToken: msg.authToken,
      domains: msg.domains || DEFAULT_REMOTE_DOMAINS,
    }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'EXAMGUARD_STOP_MONITOR') {
    chrome.storage.local.set({ examActive: false, sessionId: '', authToken: '' })
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});
