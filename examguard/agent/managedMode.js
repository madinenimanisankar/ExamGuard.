// Managed Examination Mode Verification (Phase 8).
// Read-only verification for institution-controlled Windows devices and pre-exam readiness.
// Does NOT modify or disable antivirus, Defender, Windows security features, or accessibility tools.
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function evaluateReadiness({ findings = [], sessionState = [], managedPolicy = {} } = {}) {
  const approvedApps = Array.isArray(managedPolicy.approvedApps)
    ? managedPolicy.approvedApps.map((s) => String(s).toLowerCase().trim()).filter(Boolean)
    : [];

  const incompatible = [];
  for (const f of findings) {
    const appId = String(f.appId || '').toLowerCase();
    const pname = String(f.processName || '').toLowerCase();
    const isApproved = approvedApps.some((a) => appId === a || pname.includes(a));
    if (!isApproved) {
      incompatible.push({
        appId: f.appId || pname,
        processName: f.processName,
        check: f.check,
        detail: f.detail,
      });
    }
  }

  const confirmedSessions = sessionState.filter((s) => s.confirmed);
  const ready = incompatible.length === 0 && confirmedSessions.length === 0;

  return {
    ready,
    incompatibleApps: incompatible,
    confirmedRemoteSessions: confirmedSessions.length,
    kioskRecommended: Boolean(managedPolicy.kioskRequired),
    notes: ready
      ? ['No incompatible remote-assistance tools or active remote sessions detected.']
      : [
          `Detected ${incompatible.length} incompatible active indicator(s) that should be closed before continuing.`,
          'ExamGuard never alters Windows Defender, antivirus, or accessibility software.',
        ],
  };
}

async function checkWindowsManagedPolicies(platform = process.platform) {
  if (platform !== 'win32') {
    return {
      supported: false,
      assignedAccessConfigured: false,
      appControlActive: false,
      platform,
    };
  }
  try {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      '$aa = @(Get-AssignedAccess | Select-Object -First 1)',
      '$wdac = Test-Path "C:\\Windows\\System32\\CodeIntegrity\\SiPolicy.p7b"',
      '@{ assignedAccessConfigured = ($aa.Count -gt 0); appControlActive = [bool]$wdac } | ConvertTo-Json -Compress',
    ].join('; ');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 3000,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout || '').trim() || '{}');
    return {
      supported: true,
      assignedAccessConfigured: Boolean(parsed.assignedAccessConfigured),
      appControlActive: Boolean(parsed.appControlActive),
      platform,
    };
  } catch {
    return {
      supported: true,
      assignedAccessConfigured: false,
      appControlActive: false,
      platform,
    };
  }
}

module.exports = {
  evaluateReadiness,
  checkWindowsManagedPolicies,
};
