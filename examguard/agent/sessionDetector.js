// Active Remote Session & Evidence State Classifier (Phase 3).
// Differentiates strictly between:
//   1. installed         - software/service present on disk or stopped service (never treated as active cheating)
//   2. running           - executable running with no active socket/session proof yet
//   3. network_active    - identified remote process with active/listening non-loopback network connection
//   4. session_suspected - multiple independent indicators (process + service + virtual display / window)
//   5. session_confirmed - authoritative OS session confirmation (SM_REMOTESESSION=true, active qwinsta RDP/ICA,
//                          remoting_desktop.exe session host, or correlated process + established remote-control socket + virtual display)

const SESSION_STAGES = {
  INSTALLED: 'installed',
  RUNNING: 'running',
  NETWORK_ACTIVE: 'network_active',
  SESSION_SUSPECTED: 'session_suspected',
  SESSION_CONFIRMED: 'session_confirmed',
};

function parseQwinstaOutput(qwinstaText) {
  const activeSessions = [];
  for (const rawLine of String(qwinstaText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^SESSIONNAME/i.test(line)) continue;
    const upper = line.toUpperCase();
    // Ignore standard local console session ("console") and listener ("services", "rdp-tcp")
    if (upper.includes('ACTIVE') && (upper.includes('RDP-TCP') || upper.includes('ICA-') || upper.includes('REMOTING'))) {
      activeSessions.push({
        raw: line,
        sessionType: upper.includes('ICA-') ? 'Citrix ICA' : 'Microsoft RDP',
      });
    }
  }
  return activeSessions;
}

function buildParentChildMap(processes = []) {
  const byPid = new Map();
  for (const p of Array.isArray(processes) ? processes : []) {
    if (p?.pid != null) byPid.set(Number(p.pid), p);
  }
  return byPid;
}

function classifyRemoteSessionState({
  processFindings = [],
  serviceFindings = [],
  windowFindings = [],
  networkFindings = [],
  envFindings = [],
  qwinstaSessions = [],
  installedPrograms = [],
}) {
  const assessments = new Map();

  const ensureApp = (appId, label) => {
    if (!assessments.has(appId)) {
      assessments.set(appId, {
        appId,
        application: label,
        stage: SESSION_STAGES.INSTALLED,
        signals: new Set(),
        evidence: [],
        confidence: 0.4,
      });
    }
    return assessments.get(appId);
  };

  for (const inst of installedPrograms) {
    const entry = ensureApp(inst.appId || inst.name, inst.name);
    entry.signals.add('installed');
    entry.evidence.push(inst.detail || `${inst.name} installed (inactive)`);
  }

  for (const pf of processFindings) {
    const key = pf.appId || pf.processName;
    const entry = ensureApp(key, pf.application || pf.processName);
    entry.signals.add('process_running');
    if (pf.check === 'pe_metadata_masquerade' || pf.check === 'masqueraded_system_name') {
      entry.signals.add('renamed_executable');
    }
    if (pf.parentName) {
      entry.signals.add('parent_child_tree');
    }
    // Chrome Remote Desktop actively spawns remoting_desktop.exe ONLY during an active remote desktop/support session
    if (/remoting_desktop|remoting_assistance_host/i.test(String(pf.processName || '') + String(pf.originalFilename || ''))) {
      entry.signals.add('crd_active_desktop_host');
    }
    if (pf.detail) entry.evidence.push(pf.detail);
    entry.confidence = Math.max(entry.confidence, pf.confidence || 0.85);
  }

  for (const sf of serviceFindings) {
    const key = sf.appId || sf.processName;
    const entry = ensureApp(key, sf.application || sf.processName);
    entry.signals.add('service_running');
    if (sf.detail) entry.evidence.push(sf.detail);
    entry.confidence = Math.max(entry.confidence, 0.85);
  }

  for (const wf of windowFindings) {
    const key = wf.appId || wf.processName;
    const entry = ensureApp(key, wf.application || wf.processName);
    entry.signals.add('window_visible');
    if (wf.detail) entry.evidence.push(wf.detail);
    entry.confidence = Math.max(entry.confidence, 0.9);
  }

  for (const nf of networkFindings) {
    const key = nf.appId || nf.processName;
    const entry = ensureApp(key, nf.application || nf.processName);
    if (/ESTABLISHED/i.test(String(nf.state || nf.detail || ''))) {
      entry.signals.add('network_established');
    } else {
      entry.signals.add('network_listening');
    }
    if (nf.detail) entry.evidence.push(nf.detail);
    entry.confidence = Math.max(entry.confidence, 0.9);
  }

  for (const ef of envFindings) {
    if (ef.check === 'win32_session') {
      const entry = ensureApp('windows_rdp', 'Windows Remote Desktop (RDP)');
      entry.signals.add('win32_remote_session');
      entry.evidence.push(ef.detail);
      entry.confidence = 0.99;
    } else if (ef.check === 'virtual_display') {
      const lower = String(ef.detail || '').toLowerCase();
      const key = lower.includes('parsec')
        ? 'parsec'
        : lower.includes('tightvnc')
          ? 'tightvnc'
          : lower.includes('chrome remote')
            ? 'chrome_remote_desktop'
            : 'virtual_display';
      const entry = ensureApp(key, ef.processName || 'Virtual Display');
      entry.signals.add('virtual_display');
      entry.evidence.push(ef.detail);
      entry.confidence = Math.max(entry.confidence, 0.92);
    }
  }

  for (const qs of qwinstaSessions) {
    const entry = ensureApp('windows_rdp', 'Windows Remote Desktop (RDP)');
    entry.signals.add('qwinsta_active');
    entry.evidence.push(`Active ${qs.sessionType} session (${qs.raw})`);
    entry.confidence = 0.99;
  }

  const out = [];
  for (const item of assessments.values()) {
    const s = item.signals;
    const hasAuthoritativeSession =
      s.has('win32_remote_session') ||
      s.has('qwinsta_active') ||
      s.has('crd_active_desktop_host') ||
      (s.has('process_running') && s.has('network_established') && (s.has('virtual_display') || s.has('window_visible')));

    const independentCount = [
      s.has('process_running'),
      s.has('service_running'),
      s.has('network_established') || s.has('network_listening'),
      s.has('virtual_display'),
      s.has('window_visible'),
    ].filter(Boolean).length;

    if (hasAuthoritativeSession) {
      item.stage = SESSION_STAGES.SESSION_CONFIRMED;
      item.confidence = Math.max(item.confidence, 0.96);
    } else if (s.has('network_established') || independentCount >= 3 || (s.has('process_running') && s.has('virtual_display'))) {
      item.stage = SESSION_STAGES.SESSION_SUSPECTED;
      item.confidence = Math.max(item.confidence, 0.88);
    } else if (s.has('network_listening') || (s.has('process_running') && s.has('service_running'))) {
      item.stage = SESSION_STAGES.NETWORK_ACTIVE;
      item.confidence = Math.max(item.confidence, 0.8);
    } else if (s.has('process_running') || s.has('window_visible') || s.has('service_running')) {
      item.stage = SESSION_STAGES.RUNNING;
      item.confidence = Math.max(item.confidence, 0.72);
    } else {
      item.stage = SESSION_STAGES.INSTALLED;
      item.confidence = 0.4;
    }

    out.push({
      appId: item.appId,
      application: item.application,
      sessionStage: item.stage,
      confirmed: item.stage === SESSION_STAGES.SESSION_CONFIRMED,
      signals: [...item.signals],
      confidence: Number(item.confidence.toFixed(2)),
      evidence: item.evidence.slice(0, 12),
    });
  }

  return out;
}

module.exports = {
  SESSION_STAGES,
  parseQwinstaOutput,
  buildParentChildMap,
  classifyRemoteSessionState,
};
