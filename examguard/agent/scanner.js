const { execFile } = require('child_process');
const { promisify } = require('util');
const {
  REGISTRY_VERSION,
  APPLICATION_REGISTRY,
  ACCESSIBILITY_AND_BENIGN_ALLOWLIST,
  findRegistryMatch,
  getRegistrySummary,
} = require('./registry');
const {
  SESSION_STAGES,
  parseQwinstaOutput,
  buildParentChildMap,
  classifyRemoteSessionState,
} = require('./sessionDetector');
const {
  MONITORED_REMOTE_PORTS,
  parseNetstatConnections,
  NetworkDeltaTracker,
} = require('./networkMonitor');

const execFileAsync = promisify(execFile);

// Backward-compatible signature list derived from the modular application registry.
const REMOTE_DESKTOP_SIGNATURES = APPLICATION_REGISTRY.flatMap((app) => {
  const type = app.category === 'screen_share' ? 'screen_share' : 'remote_desktop';
  const tokens = [...new Set([...(app.aliases || []), ...(app.executables || []).map((e) => e.replace(/\.exe$/i, ''))])];
  return tokens.map((tok) => ({
    match: tok.toLowerCase(),
    name: app.name,
    type,
    appId: app.id,
    confidence: app.confidence,
  }));
});

const WINDOW_TITLE_SIGNATURES = APPLICATION_REGISTRY.flatMap((app) =>
  (app.windowTitles || []).map((w) => ({
    match: w.toLowerCase(),
    name: app.name,
    type: app.category === 'screen_share' ? 'screen_share' : 'remote_desktop',
    appId: app.id,
  }))
);

const VIRTUAL_DISPLAY_HINTS = [
  { match: 'parsec virtual', label: 'Parsec Virtual Display Adapter', appId: 'parsec' },
  { match: 'tightvnc', label: 'TightVNC Mirror Driver', appId: 'tightvnc' },
  { match: 'mirage driver', label: 'VNC Mirage Display Driver', appId: 'ultravnc' },
  { match: 'luminoncore', label: 'Virtual Display Driver (LuminonCore)', appId: 'virtual_display' },
  { match: 'chrome remote desktop', label: 'Chrome Remote Desktop Virtual Display', appId: 'chrome_remote_desktop' },
  { match: 'iddsampledriver', label: 'Indirect Virtual Display Driver', appId: 'virtual_display' },
];

const MASQUERADE_NAME_PREFIXES = [
  'microsoft',
  'svchost',
  'winlogon',
  'csrss',
  'lsass',
  'services',
  'dwm',
  'taskhost',
  'winupdate',
  'windowsupdate',
];

function isAllowlistedBenign(procName = '', exePath = '') {
  const nameLower = String(procName || '').toLowerCase().trim();
  const pathLower = String(exePath || '').toLowerCase().trim();
  if (!nameLower) return false;
  if (nameLower.includes('examguard-agent')) return true;
  if (ACCESSIBILITY_AND_BENIGN_ALLOWLIST.some((a) => nameLower === a || nameLower.startsWith(a.replace(/\.exe$/i, '')))) {
    // Only allow accessibility/system names when residing in standard Windows/Program Files paths
    if (!pathLower || pathLower.startsWith('c:\\windows\\') || pathLower.startsWith('c:\\program files')) {
      return true;
    }
  }
  return false;
}

function matchSignatureText(rawText, prohibitedList = []) {
  const hit = findRegistryMatch(rawText, prohibitedList);
  if (!hit) return null;
  return {
    type: hit.type,
    appId: hit.appId,
    label: hit.name,
    category: hit.category,
    confidence: hit.confidence,
    check: hit.check,
  };
}

function matchProcessName(rawName, prohibitedList = []) {
  const clean = String(rawName || '').trim();
  if (!clean || isAllowlistedBenign(clean)) return null;
  const hit = matchSignatureText(clean, prohibitedList);
  if (!hit) return null;
  return { ...hit, processName: clean };
}

function isMasqueradingSystemName(procName, exePath) {
  const nameLower = String(procName || '').toLowerCase().replace(/\.exe$/i, '');
  const pathLower = String(exePath || '').toLowerCase();
  if (!nameLower || !pathLower) return false;
  if (pathLower.startsWith('c:\\windows\\') || pathLower.startsWith('c:\\program files\\windowsapps\\')) return false;
  return MASQUERADE_NAME_PREFIXES.some(
    (prefix) =>
      nameLower === prefix ||
      nameLower.startsWith(`${prefix}_`) ||
      nameLower.startsWith(`${prefix}-`) ||
      nameLower.startsWith(`${prefix} `)
  );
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
        appId: matched.appId,
        application: matched.label,
        processName: matched.processName,
        confidence: matched.confidence,
        check: matched.check,
        detail: `${matched.label} process active (${matched.processName})`,
      });
    }
  }
  return findings;
}

function parseWindowsProcessInspection(processes = [], prohibitedList = [], selfPid = process.pid) {
  const findings = [];
  const seen = new Set();
  const byPid = buildParentChildMap(processes);

  for (const proc of Array.isArray(processes) ? processes : []) {
    if (!proc || Number(proc.pid) === Number(selfPid)) continue;
    const name = String(proc.name || '').trim();
    const exePath = String(proc.path || '').trim();
    const cmdLine = String(proc.cmd || '').trim();
    const origName = String(proc.originalFilename || '').trim();
    const product = String(proc.productName || '').trim();
    const desc = String(proc.fileDescription || '').trim();
    const company = String(proc.companyName || '').trim();
    const signer = String(proc.signerSubject || '').trim();
    const signerStatus = String(proc.signerStatus || '').trim();
    const parent = proc.ppid != null ? byPid.get(Number(proc.ppid)) : null;
    const parentName = parent?.name || '';

    if (isAllowlistedBenign(name, exePath)) continue;

    const nameHit = matchSignatureText(name, prohibitedList);
    const metadataFields = [
      { field: 'OriginalFilename', value: origName },
      { field: 'ProductName', value: product },
      { field: 'FileDescription', value: desc },
      { field: 'CompanyName', value: company },
      { field: 'Signer', value: signer },
      { field: 'Path', value: exePath },
      { field: 'CommandLine', value: cmdLine },
    ];
    let metaHit = null;
    let metaSource = null;
    for (const item of metadataFields) {
      if (!item.value) continue;
      const m = matchSignatureText(item.value, prohibitedList);
      if (m) {
        metaHit = m;
        metaSource = item;
        break;
      }
    }

    if (metaHit && !nameHit) {
      const displayName = origName
        ? `${name || 'unknown'} [renamed ${origName}]`
        : `${name || 'unknown'} [${metaHit.label}]`;
      const key = `${metaHit.type}:${displayName.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        const proofParts = [
          origName ? `OriginalFilename: ${origName}` : '',
          product ? `Product: ${product}` : '',
          company ? `Company: ${company}` : '',
          parentName ? `Parent: ${parentName}` : '',
          exePath ? `Path: ${exePath}` : '',
        ].filter(Boolean);
        findings.push({
          type: metaHit.type,
          appId: metaHit.appId,
          application: metaHit.label,
          processName: displayName,
          pid: proc.pid ? Number(proc.pid) : undefined,
          ppid: proc.ppid ? Number(proc.ppid) : undefined,
          parentName: parentName || undefined,
          originalFilename: origName || undefined,
          productName: product || undefined,
          executablePath: exePath || undefined,
          signerSubject: signer || undefined,
          signerStatus: signerStatus || undefined,
          confidence: 0.96,
          check: 'pe_metadata_masquerade',
          detail: `Renamed/disguised ${metaHit.label} detected running as "${name}" (${proofParts.join(', ') || `${metaSource.field}: ${metaSource.value}`})`,
        });
      }
      continue;
    }

    if (nameHit) {
      const key = `${nameHit.type}:${name.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          type: nameHit.type,
          appId: nameHit.appId,
          application: nameHit.label,
          processName: name,
          pid: proc.pid ? Number(proc.pid) : undefined,
          ppid: proc.ppid ? Number(proc.ppid) : undefined,
          parentName: parentName || undefined,
          originalFilename: origName || undefined,
          productName: product || undefined,
          executablePath: exePath || undefined,
          signerSubject: signer || undefined,
          signerStatus: signerStatus || undefined,
          confidence: nameHit.confidence || 0.9,
          check: nameHit.check,
          detail: `${nameHit.label} process active (${name}${parentName ? `, parent: ${parentName}` : ''}${exePath ? ` — ${exePath}` : ''})`,
        });
      }
      continue;
    }

    if (isMasqueradingSystemName(name, exePath) && signerStatus) {
      const microsoftSigned = signerStatus === 'Valid' && /microsoft/i.test(signer);
      if (!microsoftSigned) {
        const key = `masquerade:${name.toLowerCase()}:${exePath.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({
            type: 'prohibited_app',
            appId: 'masqueraded_binary',
            application: 'Unverified Microsoft-Named Executable',
            processName: `${name} [unverified masquerade]`,
            pid: proc.pid ? Number(proc.pid) : undefined,
            ppid: proc.ppid ? Number(proc.ppid) : undefined,
            parentName: parentName || undefined,
            originalFilename: origName || undefined,
            productName: product || undefined,
            executablePath: exePath,
            signerSubject: signer || undefined,
            signerStatus,
            confidence: 0.85,
            check: 'masqueraded_system_name',
            detail: `Process "${name}" running outside Windows system folder without a valid Microsoft signature (Path: ${exePath}${signer ? `, Signer: ${signer}` : ', Unsigned'})`,
          });
        }
      }
    }
  }
  return findings;
}

function parseWindowsServicesAndWindows(envObj = {}, prohibitedList = []) {
  const findings = [];
  const seen = new Set();

  for (const svc of Array.isArray(envObj.services) ? envObj.services : []) {
    const combined = `${svc?.name || ''} ${svc?.displayName || ''} ${svc?.pathName || ''}`;
    const hit = matchSignatureText(combined, prohibitedList);
    if (hit) {
      const key = `svc:${String(svc.name || hit.label).toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          type: hit.type,
          appId: hit.appId,
          application: hit.label,
          processName: `service:${svc.name || hit.label}`,
          confidence: 0.88,
          check: 'windows_service',
          detail: `${hit.label} Windows service running (${svc.displayName || svc.name})`,
        });
      }
    }
  }

  for (const win of Array.isArray(envObj.windows) ? envObj.windows : []) {
    const title = String(win?.title || '').trim();
    if (!title) continue;
    const titleLower = title.toLowerCase();
    const hit = WINDOW_TITLE_SIGNATURES.find((w) => titleLower.includes(w.match));
    if (hit) {
      const key = `win:${hit.name.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          type: hit.type,
          appId: hit.appId,
          application: hit.name,
          processName: `${win.processName || 'browser'} (${hit.name})`,
          confidence: 0.9,
          check: 'window_title',
          detail: `${hit.name} window open ("${title.slice(0, 120)}")`,
        });
      }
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
    const pid = Number(parts[0]) || undefined;
    const comm = parts[1] || parts[0];
    if (isAllowlistedBenign(comm)) continue;
    const fullArgs = parts.slice(1).join(' ');
    const matched = matchProcessName(comm, prohibitedList) || matchSignatureText(fullArgs, prohibitedList);
    if (matched) {
      const procLabel = matched.processName || comm;
      const isRenamed = !matchProcessName(comm, prohibitedList) && fullArgs !== comm;
      const key = procLabel.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          type: matched.type,
          appId: matched.appId,
          application: matched.label,
          processName: isRenamed ? `${comm} [${matched.label}]` : procLabel,
          pid,
          confidence: matched.confidence || 0.85,
          check: isRenamed ? 'pe_metadata_masquerade' : matched.check,
          detail: `${matched.label} process active (${fullArgs.slice(0, 180)})`,
        });
      }
    }
  }
  return findings;
}

function parseNetstatPorts(netstatText, pidMap = null, prohibitedList = []) {
  return parseNetstatConnections(netstatText, pidMap, prohibitedList);
}

function parseWindowsEnvironmentCheck(psJsonText) {
  const findings = [];
  if (!psJsonText || !String(psJsonText).trim()) return findings;
  try {
    const parsed = JSON.parse(String(psJsonText).trim());
    if (parsed.rdpSession === true) {
      findings.push({
        type: 'remote_desktop',
        appId: 'windows_rdp',
        application: 'Windows Remote Desktop (RDP)',
        processName: 'SM_REMOTESESSION',
        confidence: 0.99,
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
          appId: hint.appId,
          application: hint.label,
          processName: String(adapter).slice(0, 80),
          confidence: 0.92,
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

async function runExec(cmd, args, timeout = 3500) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    return stdout || '';
  } catch {
    return '';
  }
}

const peMetaCache = new Map();
const networkDeltaTracker = new NetworkDeltaTracker();
let previousPids = new Set();

function trackProcessLifecycle(procs = []) {
  const current = new Set();
  const started = [];
  for (const p of procs) {
    if (!p?.pid) continue;
    current.add(Number(p.pid));
    if (previousPids.size > 0 && !previousPids.has(Number(p.pid))) {
      started.push({ pid: Number(p.pid), name: p.name, path: p.path });
    }
  }
  const exited = [];
  for (const oldPid of previousPids) {
    if (!current.has(oldPid)) exited.push(oldPid);
  }
  previousPids = current;
  return { started, exited };
}

function buildWindowsDeepScanScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Windows.Forms',
    '$adapters = @(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name)',
    '$rdp = [System.Windows.Forms.SystemInformation]::TerminalServerSession',
    '$services = @(Get-CimInstance Win32_Service -Filter "State=\'Running\'" | Select-Object @{N=\'name\';E={$_.Name}},@{N=\'displayName\';E={$_.DisplayName}},@{N=\'pathName\';E={$_.PathName}})',
    '$windows = @(Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object @{N=\'processName\';E={$_.ProcessName}},@{N=\'title\';E={$_.MainWindowTitle}})',
    '$procs = @(Get-CimInstance Win32_Process | Select-Object @{N=\'pid\';E={$_.ProcessId}},@{N=\'ppid\';E={$_.ParentProcessId}},@{N=\'name\';E={$_.Name}},@{N=\'path\';E={$_.ExecutablePath}},@{N=\'cmd\';E={if($_.CommandLine){$_.CommandLine.Substring(0,[Math]::Min(240,$_.CommandLine.Length))}else{\'\'}}})',
    '@{ rdpSession = $rdp; adapters = $adapters; services = $services; windows = $windows; procs = $procs } | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');
}

async function enrichWindowsProcessMetadata(procs = []) {
  const toInspect = [];
  const seenPaths = new Set();
  for (const p of procs) {
    const exe = String(p?.path || '').trim();
    if (!exe) continue;
    const lower = exe.toLowerCase();
    if (lower.startsWith('c:\\windows\\system32\\') || lower.startsWith('c:\\windows\\winsxs\\')) continue;
    if (peMetaCache.has(lower) || seenPaths.has(lower)) continue;
    seenPaths.add(lower);
    toInspect.push(exe);
  }

  if (toInspect.length > 0) {
    const batch = toInspect.slice(0, 60);
    const pathsB64 = Buffer.from(JSON.stringify(batch), 'utf8').toString('base64');
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `$paths = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${pathsB64}')) | ConvertFrom-Json`,
      '$out = @{}',
      'foreach ($p in $paths) {',
      '  if (-not (Test-Path -LiteralPath $p)) { continue }',
      '  $vi = (Get-Item -LiteralPath $p).VersionInfo',
      '  $sig = Get-AuthenticodeSignature -LiteralPath $p',
      '  $out[$p.ToLower()] = @{',
      '    originalFilename = [string]$vi.OriginalFilename;',
      '    productName = [string]$vi.ProductName;',
      '    fileDescription = [string]$vi.FileDescription;',
      '    companyName = [string]$vi.CompanyName;',
      '    signerSubject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { "" };',
      '    signerStatus = [string]$sig.Status',
      '  }',
      '}',
      '$out | ConvertTo-Json -Depth 3 -Compress',
    ].join('; ');
    const jsonText = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 4500);
    try {
      const parsed = JSON.parse(String(jsonText || '').trim() || '{}');
      for (const [k, v] of Object.entries(parsed)) {
        peMetaCache.set(k.toLowerCase(), v || {});
      }
      if (peMetaCache.size > 500) peMetaCache.clear();
    } catch { /* ignore malformed metadata JSON */ }
  }

  return procs.map((p) => {
    const exe = String(p?.path || '').trim().toLowerCase();
    const meta = exe ? peMetaCache.get(exe) : null;
    return meta ? { ...p, ...meta } : p;
  });
}

async function runFullScan({ prohibitedList = [], platform = process.platform } = {}) {
  const findings = [];
  let sessionAssessments = [];
  let networkFindings = [];
  let processDeltas = { started: [], exited: [] };

  if (platform === 'win32') {
    const [taskCsv, netstatOut, qwinstaOut, psDeepOut] = await Promise.all([
      runExec('tasklist.exe', ['/FO', 'CSV', '/NH']),
      runExec('netstat.exe', ['-ano']),
      runExec('qwinsta.exe', []),
      runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', buildWindowsDeepScanScript()], 4500),
    ]);

    let deepObj = {};
    try {
      deepObj = JSON.parse(String(psDeepOut || '').trim() || '{}');
    } catch {
      deepObj = {};
    }

    const enrichedProcs = await enrichWindowsProcessMetadata(Array.isArray(deepObj.procs) ? deepObj.procs : []);
    processDeltas = trackProcessLifecycle(enrichedProcs);
    const pidMap = new Map();
    for (const p of enrichedProcs) {
      if (p?.pid) pidMap.set(Number(p.pid), p);
    }

    const procFindings = parseWindowsProcessInspection(enrichedProcs, prohibitedList, process.pid);
    const svcAndWinFindings = parseWindowsServicesAndWindows(deepObj, prohibitedList);
    const serviceFindings = svcAndWinFindings.filter((f) => f.check === 'windows_service');
    const windowFindings = svcAndWinFindings.filter((f) => f.check === 'window_title');
    const envFindings = parseWindowsEnvironmentCheck(psDeepOut);
    networkFindings = parseNetstatPorts(netstatOut, pidMap, prohibitedList);
    const netDelta = networkDeltaTracker.diff(networkFindings);
    const qwinstaSessions = parseQwinstaOutput(qwinstaOut);

    sessionAssessments = classifyRemoteSessionState({
      processFindings: procFindings,
      serviceFindings,
      windowFindings,
      networkFindings: netDelta.active,
      envFindings,
      qwinstaSessions,
    });

    const stageByApp = new Map(sessionAssessments.map((s) => [s.appId, s]));
    const attachStage = (arr) =>
      arr.map((item) => {
        const st = stageByApp.get(item.appId);
        return st ? { ...item, sessionStage: st.sessionStage, confirmedSession: st.confirmed } : item;
      });

    const deepFindings = attachStage([
      ...procFindings,
      ...svcAndWinFindings,
      ...envFindings,
      ...networkFindings,
    ]);

    for (const qs of qwinstaSessions) {
      deepFindings.push({
        type: 'remote_desktop',
        appId: 'windows_rdp',
        application: 'Windows Remote Desktop (RDP)',
        processName: qs.sessionType,
        sessionStage: SESSION_STAGES.SESSION_CONFIRMED,
        confirmedSession: true,
        confidence: 0.99,
        check: 'qwinsta_session',
        detail: `Confirmed active ${qs.sessionType} session (${qs.raw})`,
      });
    }

    const seenProc = new Set(deepFindings.map((f) => String(f.processName || '').toLowerCase()));
    for (const tf of parseWindowsTasklistCsv(taskCsv, prohibitedList)) {
      const base = tf.processName.toLowerCase();
      if (!seenProc.has(base) && !deepFindings.some((d) => String(d.processName || '').toLowerCase().includes(base))) {
        findings.push(tf);
      }
    }
    findings.push(...deepFindings);
  } else {
    const [psOut, netOut] = await Promise.all([
      runExec('ps', ['-eo', 'pid,comm,args']),
      platform === 'linux' ? runExec('ss', ['-tulnp']) : runExec('lsof', ['-i', '-nP']),
    ]);
    const procFindings = parseLinuxPsOutput(psOut, prohibitedList);
    networkFindings = parseNetstatPorts(netOut, null, prohibitedList);
    sessionAssessments = classifyRemoteSessionState({
      processFindings: procFindings,
      networkFindings,
    });
    findings.push(...procFindings, ...networkFindings);
  }

  return {
    registryVersion: REGISTRY_VERSION,
    findings,
    sessionAssessments,
    networkFindings,
    processDeltas,
  };
}

async function runOsScan(opts = {}) {
  const full = await runFullScan(opts);
  return full.findings;
}

module.exports = {
  REGISTRY_VERSION,
  REMOTE_DESKTOP_SIGNATURES,
  WINDOW_TITLE_SIGNATURES,
  MONITORED_REMOTE_PORTS,
  VIRTUAL_DISPLAY_HINTS,
  MASQUERADE_NAME_PREFIXES,
  isAllowlistedBenign,
  matchSignatureText,
  matchProcessName,
  isMasqueradingSystemName,
  parseWindowsTasklistCsv,
  parseWindowsProcessInspection,
  parseWindowsServicesAndWindows,
  parseLinuxPsOutput,
  parseNetstatPorts,
  parseWindowsEnvironmentCheck,
  getRegistrySummary,
  runFullScan,
  runOsScan,
};
