// Process-Attributed Network Monitor (Phase 4).
// Maps TCP/UDP sockets to owning PID & Executable identity without reading packet contents
// and without flagging normal browser HTTPS (443) traffic.
const { APPLICATION_REGISTRY, findRegistryMatch } = require('./registry');

const MONITORED_REMOTE_PORTS = [
  { port: 3389, label: 'RDP (TCP 3389)', type: 'remote_desktop', proto: 'TCP', appId: 'windows_rdp' },
  { port: 5800, label: 'TightVNC HTTP (TCP 5800)', type: 'remote_desktop', proto: 'TCP', appId: 'tightvnc' },
  { port: 5900, label: 'VNC / TightVNC RFB (TCP 5900)', type: 'remote_desktop', proto: 'TCP', appId: 'tightvnc' },
  { port: 5901, label: 'VNC Display :1 (TCP 5901)', type: 'remote_desktop', proto: 'TCP', appId: 'tightvnc' },
  { port: 5902, label: 'VNC Display :2 (TCP 5902)', type: 'remote_desktop', proto: 'TCP', appId: 'tightvnc' },
  { port: 5938, label: 'TeamViewer (5938)', type: 'remote_desktop', proto: 'ANY', appId: 'teamviewer' },
  { port: 5999, label: 'RealVNC Management (5999)', type: 'remote_desktop', proto: 'TCP', appId: 'realvnc' },
  { port: 6568, label: 'AnyDesk Discovery/Control (6568)', type: 'remote_desktop', proto: 'ANY', appId: 'anydesk' },
  { port: 6783, label: 'Splashtop Streamer (6783)', type: 'remote_desktop', proto: 'ANY', appId: 'splashtop' },
  { port: 7070, label: 'AnyDesk Direct (7070)', type: 'remote_desktop', proto: 'ANY', appId: 'anydesk' },
  { port: 8000, label: 'Parsec P2P (UDP 8000)', type: 'remote_desktop', proto: 'UDP', appId: 'parsec' },
  { port: 8040, label: 'ConnectWise ScreenConnect (8040)', type: 'remote_desktop', proto: 'ANY', appId: 'connectwise_control' },
  { port: 8041, label: 'ConnectWise ScreenConnect (8041)', type: 'remote_desktop', proto: 'ANY', appId: 'connectwise_control' },
  { port: 21115, label: 'RustDesk NAT/Control (21115)', type: 'remote_desktop', proto: 'ANY', appId: 'rustdesk' },
  { port: 21116, label: 'RustDesk ID/Relay (21116)', type: 'remote_desktop', proto: 'ANY', appId: 'rustdesk' },
  { port: 21117, label: 'RustDesk Relay (21117)', type: 'remote_desktop', proto: 'ANY', appId: 'rustdesk' },
  { port: 21118, label: 'RustDesk WebSocket (21118)', type: 'remote_desktop', proto: 'TCP', appId: 'rustdesk' },
  { port: 21119, label: 'RustDesk WebSocket (21119)', type: 'remote_desktop', proto: 'TCP', appId: 'rustdesk' },
  { port: 47984, label: 'Moonlight/Sunshine Stream (47984)', type: 'remote_desktop', proto: 'TCP', appId: 'moonlight' },
  { port: 47989, label: 'Moonlight/Sunshine RTSP (47989)', type: 'remote_desktop', proto: 'TCP', appId: 'moonlight' },
];

function lookupPidInfo(pidMap, pidStr) {
  if (!pidMap || !pidStr) return null;
  const num = Number(pidStr);
  if (!num) return null;
  if (pidMap instanceof Map) return pidMap.get(num) || pidMap.get(String(num)) || null;
  return pidMap[num] || pidMap[String(num)] || null;
}

function parseNetstatConnections(netstatText, pidMap = null, prohibitedList = []) {
  const findings = [];
  const seenKeys = new Set();
  const observedAt = new Date().toISOString();

  for (const rawLine of String(netstatText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const upper = trimmed.toUpperCase();
    const isUdp = upper.startsWith('UDP');
    const isTcp = upper.startsWith('TCP');
    if (!isTcp && !isUdp) continue;
    if (isTcp && !upper.includes('LISTENING') && !upper.includes('LISTEN') && !upper.includes('ESTABLISHED')) continue;

    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 3) continue;
    const protocol = isUdp ? 'UDP' : 'TCP';
    const localAddr = tokens[1] || '';
    const remoteAddr = isUdp ? '*:*' : (tokens[2] || '');
    const state = isUdp ? 'UDP_BOUND' : (tokens[3] || '');
    const pidToken = tokens[tokens.length - 1];
    const pid = Number(pidToken) || undefined;
    const procInfo = lookupPidInfo(pidMap, pidToken);
    const isLoopbackOnly = localAddr.startsWith('127.0.0.1:') && upper.includes('LISTENING');

    const lm = localAddr.match(/:(\d+)$/);
    const rm = remoteAddr.match(/:(\d+)$/);
    const localPort = lm ? Number(lm[1]) : null;
    const remotePort = rm ? Number(rm[1]) : null;

    const candidatePorts = [localPort, remotePort].filter((p) => p != null);
    let matchedPortRule = null;
    let matchedPort = null;
    for (const p of candidatePorts) {
      const hit = MONITORED_REMOTE_PORTS.find((rule) => {
        if (rule.port !== p) return false;
        if (rule.proto === 'TCP' && isUdp) return false;
        if (rule.proto === 'UDP' && !isUdp) return false;
        return true;
      });
      if (hit) {
        matchedPortRule = hit;
        matchedPort = p;
        break;
      }
    }

    // Also inspect non-standard ports IF the owning PID belongs to an identified remote-desktop executable
    let procAppMatch = null;
    if (procInfo) {
      const identityText = `${procInfo.name || ''} ${procInfo.originalFilename || ''} ${procInfo.productName || ''} ${procInfo.path || ''}`;
      procAppMatch = findRegistryMatch(identityText, prohibitedList);
    }

    if (!matchedPortRule && !(procAppMatch && (state === 'ESTABLISHED' || localPort))) continue;
    if (isLoopbackOnly && matchedPort === 3389) continue;

    // Never flag normal browser HTTPS traffic unless the process itself is an identified remote-desktop host binary
    if (!matchedPortRule && remotePort === 443 && !procAppMatch) continue;

    const appId = procAppMatch?.appId || matchedPortRule?.appId || `port-${matchedPort}`;
    const dedupKey = `${pid || 0}:${matchedPort || localPort || 0}:${state}:${appId}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const appMeta = APPLICATION_REGISTRY.find((a) => a.id === appId);
    const ownerName = procInfo?.name ? `${procInfo.name} (port ${matchedPort || remotePort || localPort})` : `port-${matchedPort}`;
    const ownerDetail = procInfo?.name
      ? ` — Process: ${procInfo.name} (PID ${pid}${procInfo.path ? `, ${procInfo.path}` : ''})`
      : '';

    findings.push({
      type: procAppMatch?.type || matchedPortRule?.type || 'remote_desktop',
      appId,
      application: procAppMatch?.name || appMeta?.name || matchedPortRule?.label || ownerName,
      processName: ownerName,
      pid,
      executablePath: procInfo?.path || undefined,
      originalFilename: procInfo?.originalFilename || undefined,
      productName: procInfo?.productName || undefined,
      localAddress: localAddr,
      remoteAddress: remoteAddr,
      port: matchedPort || remotePort || localPort,
      protocol,
      state,
      observedAt,
      confidence: procAppMatch && matchedPortRule ? 0.97 : procAppMatch ? 0.9 : 0.84,
      check: 'network_port',
      detail: `${matchedPortRule ? matchedPortRule.label : `${procAppMatch.name} network ${state.toLowerCase()}`} (${localAddr} -> ${remoteAddr})${ownerDetail}`,
    });
  }

  return findings;
}

class NetworkDeltaTracker {
  constructor() {
    this.previousKeys = new Set();
  }

  diff(connections = []) {
    const nextKeys = new Set();
    const added = [];
    for (const c of connections) {
      const k = `${c.pid || 0}:${c.protocol}:${c.localAddress}:${c.remoteAddress}:${c.state}`;
      nextKeys.add(k);
      if (!this.previousKeys.has(k)) added.push(c);
    }
    this.previousKeys = nextKeys;
    return { active: connections, added };
  }
}

module.exports = {
  MONITORED_REMOTE_PORTS,
  parseNetstatConnections,
  NetworkDeltaTracker,
};
