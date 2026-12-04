const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

// Built-in OS process & service signatures for remote control & screen capture.
const REMOTE_DESKTOP_SIGNATURES = [
  { match: 'parsecd', name: 'Parsec Daemon (parsecd)', type: 'remote_desktop' },
  { match: 'pservice', name: 'Parsec Service (pservice)', type: 'remote_desktop' },
  { match: 'parsec', name: 'Parsec Remote Desktop', type: 'remote_desktop' },
  { match: 'tvnserver', name: 'TightVNC Server (tvnserver)', type: 'remote_desktop' },
  { match: 'tvnviewer', name: 'TightVNC Viewer (tvnviewer)', type: 'remote_desktop' },
  { match: 'tightvnc', name: 'TightVNC', type: 'remote_desktop' },
  { match: 'winvnc', name: 'VNC Server (winvnc)', type: 'remote_desktop' },
  { match: 'vncserver', name: 'VNC Server', type: 'remote_desktop' },
  { match: 'vncviewer', name: 'VNC Viewer', type: 'remote_desktop' },
  { match: 'x11vnc', name: 'x11vnc Server', type: 'remote_desktop' },
  { match: 'xtigervnc', name: 'TigerVNC Server', type: 'remote_desktop' },
  { match: 'anydesk', name: 'AnyDesk', type: 'remote_desktop' },
  { match: 'teamviewer', name: 'TeamViewer', type: 'remote_desktop' },
  { match: 'rustdesk', name: 'RustDesk', type: 'remote_desktop' },
  { match: 'remoting_host', name: 'Chrome Remote Desktop Host', type: 'remote_desktop' },
  { match: 'mstsc', name: 'Microsoft Remote Desktop (mstsc)', type: 'remote_desktop' },
  { match: 'rdpclip', name: 'RDP Clipboard Monitor (rdpclip)', type: 'remote_desktop' },
  { match: 'ultraviewer', name: 'UltraViewer', type: 'remote_desktop' },
  { match: 'aa_v3', name: 'Ammyy Admin', type: 'remote_desktop' },
  { match: 'srserver', name: 'Splashtop Streamer', type: 'remote_desktop' },
  { match: 'nxserver', name: 'NoMachine Server', type: 'remote_desktop' },
  { match: 'screenconnect', name: 'ConnectWise ScreenConnect', type: 'remote_desktop' },
  { match: 'supremo', name: 'SupRemo Remote Desktop', type: 'remote_desktop' },
  { match: 'obs64', name: 'OBS Studio (64-bit)', type: 'screen_share' },
  { match: 'obs32', name: 'OBS Studio (32-bit)', type: 'screen_share' },
];

const MONITORED_REMOTE_PORTS = [
  { port: 3389, label: 'RDP (TCP 3389)', type: 'remote_desktop' },
  { port: 5800, label: 'TightVNC HTTP (TCP 5800)', type: 'remote_desktop' },
  { port: 5900, label: 'VNC / TightVNC RFB (TCP 5900)', type: 'remote_desktop' },
  { port: 5901, label: 'VNC Display :1 (TCP 5901)', type: 'remote_desktop' },
  { port: 5938, label: 'TeamViewer (TCP 5938)', type: 'remote_desktop' },
  { port: 7070, label: 'AnyDesk Direct (TCP 7070)', type: 'remote_desktop' },
];

const VIRTUAL_DISPLAY_HINTS = [
  { match: 'parsec virtual', label: 'Parsec Virtual Display Adapter' },
  { match: 'tightvnc', label: 'TightVNC Mirror Driver' },
  { match: 'mirage driver', label: 'VNC Mirage Display Driver' },
  { match: 'luminoncore', label: 'Virtual Display Driver (LuminonCore)' },
];

function matchProcessName(rawName, prohibitedList = []) {
  const lower = String(rawName || '').trim().toLowerCase();
  if (!lower) return null;

  for (const sig of REMOTE_DESKTOP_SIGNATURES) {
    if (lower.includes(sig.match)) {
      return { type: sig.type, processName: rawName.trim(), label: sig.name, check: 'os_process' };
    }
  }

  for (const custom of prohibitedList) {
    const token = String(custom || '').trim().toLowerCase();
    if (token.length >= 3 && lower.includes(token)) {
      return { type: 'prohibited_app', processName: rawName.trim(), label: `Prohibited app (${custom})`, check: 'prohibited_list' };
    }
  }

  return null;
}

function parseWindowsTasklistCsv(csvText, prohibitedList = []) {
  const findings = [];
  const seen = new Set();
  for (const line of String(csvText || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const firstCol = line.split('","')[0]?.replace(/^"/, '').replace(/"$/, '').trim();
    const matched = matchProcessName(firstCol, prohibitedList);
    if (matched && !seen.has(matched.processName.toLowerCase())) {
      seen.add(matched.processName.toLowerCase());
      findings.push({
        type: matched.type,
        processName: matched.processName,
        check: matched.check,
        detail: `${matched.label} process active (${matched.processName})`,
      });
    }
  }
  return findings;
}

function parseLinuxPsOutput(psText, prohibitedList = []) {
  const findings = [];
  const seen = new Set();
  for (const line of String(psText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\b/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s+/);
    const comm = parts.slice(1).join(' ') || parts[0];
    const matched = matchProcessName(comm, prohibitedList);
    if (matched && !seen.has(matched.processName.toLowerCase())) {
      seen.add(matched.processName.toLowerCase());
      findings.push({
        type: matched.type,
        processName: matched.processName,
        check: matched.check,
        detail: `${matched.label} process active (${matched.processName})`,
      });
    }
  }
  return findings;
}

function parseNetstatPorts(netstatText) {
  const findings = [];
  const seenPorts = new Set();
  for (const line of String(netstatText || '').split(/\r?\n/)) {
    const upper = line.toUpperCase();
    if (!upper.includes('LISTENING') && !upper.includes('LISTEN') && !upper.includes('ESTABLISHED')) continue;
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3) continue;
    const localAddr = tokens[1] || '';
    const remoteAddr = tokens[2] || '';
    const isLoopbackOnly = localAddr.startsWith('127.0.0.1:') && upper.includes('LISTENING');
    const ports = [];
    const lm = localAddr.match(/:(\d+)$/);
    const rm = remoteAddr.match(/:(\d+)$/);
    if (lm) ports.push(Number(lm[1]));
    if (rm) ports.push(Number(rm[1]));
    for (const port of ports) {
      const hit = MONITORED_REMOTE_PORTS.find((p) => p.port === port);
      if (!hit || seenPorts.has(port)) continue;
      if (isLoopbackOnly && port === 3389) continue;
      seenPorts.add(port);
      findings.push({
        type: hit.type,
        processName: `port-${port}`,
        port,
        check: 'network_port',
        detail: `${hit.label} active socket (${localAddr} -> ${remoteAddr})`,
      });
    }
  }
  return findings;
}

function parseWindowsEnvironmentCheck(psJsonText) {
  const findings = [];
  if (!psJsonText || !String(psJsonText).trim()) return findings;
  try {
    const parsed = JSON.parse(String(psJsonText).trim());
    if (parsed.rdpSession === true) {
      findings.push({
        type: 'remote_desktop',
        processName: 'SM_REMOTESESSION',
        check: 'win32_session',
        detail: 'Windows reports active Remote Desktop session (SM_REMOTESESSION=true)',
      });
    }
    const adapters = Array.isArray(parsed.adapters) ? parsed.adapters : [parsed.adapters].filter(Boolean);
    for (const adapter of adapters) {
      const lower = String(adapter || '').toLowerCase();
      const hint = VIRTUAL_DISPLAY_HINTS.find((h) => lower.includes(h.match));
      if (hint) {
        findings.push({
          type: 'remote_desktop',
          processName: String(adapter).slice(0, 80),
          check: 'virtual_display',
          detail: `${hint.label} detected (${adapter})`,
        });
      }
    }
  } catch {
    /* ignore malformed environment output */
  }
  return findings;
}

async function runExec(cmd, args, timeout = 3000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 });
    return stdout || '';
  } catch {
    return '';
  }
}

async function runOsScan({ prohibitedList = [], platform = process.platform } = {}) {
  const findings = [];
  if (platform === 'win32') {
    const [taskCsv, netstatOut, psEnvOut] = await Promise.all([
      runExec('tasklist.exe', ['/FO', 'CSV', '/NH']),
      runExec('netstat.exe', ['-ano', '-p', 'TCP']),
      runExec('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; $adapters = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name); @{ rdpSession = [System.Windows.Forms.SystemInformation]::TerminalServerSession; adapters = $adapters } | ConvertTo-Json -Compress',
      ]),
    ]);
    findings.push(...parseWindowsTasklistCsv(taskCsv, prohibitedList));
    findings.push(...parseNetstatPorts(netstatOut));
    findings.push(...parseWindowsEnvironmentCheck(psEnvOut));
  } else {
    const [psOut, netOut] = await Promise.all([
      runExec('ps', ['-eo', 'pid,comm']),
      platform === 'linux' ? runExec('ss', ['-tlnp']) : runExec('lsof', ['-iTCP', '-sTCP:LISTEN', '-nP']),
    ]);
    findings.push(...parseLinuxPsOutput(psOut, prohibitedList));
    findings.push(...parseNetstatPorts(netOut));
  }
  return findings;
}

module.exports = {
  REMOTE_DESKTOP_SIGNATURES,
  MONITORED_REMOTE_PORTS,
  VIRTUAL_DISPLAY_HINTS,
  matchProcessName,
  parseWindowsTasklistCsv,
  parseLinuxPsOutput,
  parseNetstatPorts,
  parseWindowsEnvironmentCheck,
  runOsScan,
};
