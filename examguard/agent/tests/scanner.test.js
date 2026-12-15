const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseWindowsTasklistCsv,
  parseWindowsProcessInspection,
  parseWindowsServicesAndWindows,
  parseLinuxPsOutput,
  parseNetstatPorts,
  parseWindowsEnvironmentCheck,
} = require('../scanner');
const { APPLICATION_REGISTRY, getRegistrySummary } = require('../registry');
const { SESSION_STAGES, parseQwinstaOutput, classifyRemoteSessionState } = require('../sessionDetector');
const { NetworkDeltaTracker } = require('../networkMonitor');
const { evaluateReadiness } = require('../managedMode');
const { AGENT_VERSION, parseDeepLinkUri, parseArgs, isAllowedBridgeOrigin, shouldAutoSelfInstall } = require('../index');
const { buildRegistryCommands, stopRunningInstallAgent } = require('../setup-windows');

describe('ExamGuard Companion Agent OS Scanners', () => {
  it('detects Parsec and TightVNC from Windows tasklist CSV output', () => {
    const sampleCsv = [
      '"chrome.exe","4120","Console","1","180,200 K"',
      '"parsecd.exe","9812","Services","0","42,100 K"',
      '"tvnserver.exe","6420","Services","0","12,400 K"',
    ].join('\n');

    const findings = parseWindowsTasklistCsv(sampleCsv, ['discord']);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].type, 'remote_desktop');
    assert.equal(findings[0].processName, 'parsecd.exe');
    assert.equal(findings[1].type, 'remote_desktop');
    assert.equal(findings[1].processName, 'tvnserver.exe');
  });

  it('detects custom prohibitedList processes alongside Linux/macOS remote tools', () => {
    const psOut = [
      '  PID COMMAND',
      ' 1022 node',
      ' 2411 rustdesk',
      ' 3890 telegram-desktop',
    ].join('\n');

    const findings = parseLinuxPsOutput(psOut, ['telegram']);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].type, 'remote_desktop');
    assert.equal(findings[1].type, 'prohibited_app');
  });

  it('detects active TightVNC TCP 5900 and AnyDesk 7070 connections from netstat output', () => {
    const netstatOut = [
      '  TCP    0.0.0.0:5900           0.0.0.0:0              LISTENING       6420',
      '  TCP    192.168.1.22:55110     198.51.100.4:7070      ESTABLISHED     8210',
    ].join('\n');

    const findings = parseNetstatPorts(netstatOut);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].port, 5900);
    assert.equal(findings[1].port, 7070);
  });

  it('detects Parsec Virtual Display Adapter and Windows RDP terminal session', () => {
    const jsonOut = JSON.stringify({
      rdpSession: true,
      adapters: ['NVIDIA GeForce RTX 4060', 'Parsec Virtual Display Adapter'],
    });
    const findings = parseWindowsEnvironmentCheck(jsonOut);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].check, 'win32_session');
    assert.equal(findings[1].check, 'virtual_display');
  });

  it('parses examguard:// deep-link pairing URIs and CLI args cleanly', () => {
    const uri = 'examguard://pair?token=tok123.abc&api=https%3A%2F%2Fapi.examguard.example';
    const parsed = parseDeepLinkUri(uri);
    assert.equal(parsed.action, 'pair');
    assert.equal(parsed.token, 'tok123.abc');
    assert.equal(parsed.apiUrl, 'https://api.examguard.example');

    const args = parseArgs([uri, '--background']);
    assert.equal(args.token, 'tok123.abc');
    assert.equal(args.apiUrl, 'https://api.examguard.example');
    assert.equal(args.background, true);
  });

  it('builds per-user HKCU registry commands for examguard:// protocol and startup', () => {
    const cfg = buildRegistryCommands({
      agentDir: 'C:\\ExamGuard\\agent',
      exePath: 'C:\\ExamGuard\\agent\\dist\\nonexistent.exe',
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    });
    assert.equal(cfg.useExe, false);
    assert.match(cfg.targetCmd, /index\.js" "%1"$/);
    assert.equal(cfg.protocolCommands.length, 3);
    assert.equal(cfg.startupCommands[0][1], 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run');
  });

  it('triggers automatic self-install when packaged exe runs outside its install directory', () => {
    assert.equal(
      shouldAutoSelfInstall({
        args: parseArgs([]),
        platform: 'win32',
        isPackaged: true,
        execPath: 'C:\\Users\\cand\\Downloads\\examguard-agent.exe',
        installDir: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent',
      }),
      true
    );
    assert.equal(
      shouldAutoSelfInstall({
        args: parseArgs(['--background']),
        platform: 'win32',
        isPackaged: true,
        execPath: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent\\examguard-agent.exe',
        installDir: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent',
      }),
      false
    );
    assert.equal(
      shouldAutoSelfInstall({
        args: parseArgs(['examguard://wake']),
        platform: 'win32',
        isPackaged: true,
        execPath: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent\\examguard-agent.exe',
        installDir: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent',
      }),
      false
    );
    assert.equal(
      shouldAutoSelfInstall({
        args: parseArgs(['--install']),
        platform: 'win32',
        isPackaged: false,
        execPath: 'node.exe',
        installDir: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent',
      }),
      true
    );
  });

  it('detects Chrome Remote Desktop processes, Windows service, and browser window titles', () => {
    const csv = [
      '"remoting_native_messaging_host.exe","3210","Console","1","28,000 K"',
      '"remoting_desktop.exe","4112","Console","1","45,100 K"',
    ].join('\n');
    const procFindings = parseWindowsTasklistCsv(csv);
    assert.equal(procFindings.length, 2);
    assert.equal(procFindings[0].type, 'remote_desktop');
    assert.equal(procFindings[1].type, 'remote_desktop');

    const svcAndWin = parseWindowsServicesAndWindows({
      services: [
        { name: 'chromoting', displayName: 'Chrome Remote Desktop Service', pathName: 'C:\\Program Files\\Google\\Chrome Remote Desktop\\remoting_host.exe' },
      ],
      windows: [
        { processName: 'chrome', title: 'Chrome Remote Desktop - Google Chrome' },
      ],
    });
    assert.equal(svcAndWin.length, 2);
    assert.equal(svcAndWin[0].check, 'windows_service');
    assert.equal(svcAndWin[1].check, 'window_title');
  });

  it('detects renamed TightVNC / Parsec disguised as microsoft.exe via PE metadata, unsigned masquerade, and PID sockets', () => {
    const procs = [
      {
        pid: 6420,
        name: 'microsoft.exe',
        path: 'C:\\Users\\cand\\Desktop\\microsoft.exe',
        originalFilename: 'tvnserver.exe',
        productName: 'TightVNC',
        companyName: 'GlavSoft LLC',
        signerStatus: 'NotSigned',
      },
      {
        pid: 7770,
        name: 'microsoft_update.exe',
        path: 'C:\\Users\\cand\\Downloads\\microsoft_update.exe',
        originalFilename: '',
        productName: '',
        companyName: '',
        signerStatus: 'NotSigned',
      },
      {
        pid: 8880,
        name: 'MicrosoftEdgeUpdate.exe',
        path: 'C:\\Program Files (x86)\\Microsoft\\EdgeUpdate\\MicrosoftEdgeUpdate.exe',
        originalFilename: 'MicrosoftEdgeUpdate.exe',
        productName: 'Microsoft Edge Update',
        companyName: 'Microsoft Corporation',
        signerSubject: 'CN=Microsoft Corporation, O=Microsoft Corporation',
        signerStatus: 'Valid',
      },
    ];

    const procFindings = parseWindowsProcessInspection(procs, [], 9999);
    assert.equal(procFindings.length, 2);
    assert.equal(procFindings[0].type, 'remote_desktop');
    assert.equal(procFindings[0].check, 'pe_metadata_masquerade');
    assert.match(procFindings[0].processName, /renamed tvnserver\.exe/);
    assert.match(procFindings[0].detail, /TightVNC/);
    assert.equal(procFindings[1].type, 'prohibited_app');
    assert.equal(procFindings[1].check, 'masqueraded_system_name');

    const netstatOut = [
      '  TCP    0.0.0.0:5900           0.0.0.0:0              LISTENING       6420',
      '  UDP    0.0.0.0:8000           *:*                                    6420',
    ].join('\n');
    const pidMap = new Map([[6420, procs[0]]]);
    const netFindings = parseNetstatPorts(netstatOut, pidMap);
    assert.equal(netFindings.length, 2);
    assert.match(netFindings[0].processName, /microsoft\.exe/);
    assert.match(netFindings[0].detail, /PID 6420/);
  });

  it('covers all 14 required remote-assistance apps and zero false-positives on accessibility/benign HTTPS', () => {
    const summary = getRegistrySummary();
    const ids = new Set(summary.applications.map((a) => a.id));
    for (const required of [
      'anydesk', 'teamviewer', 'rustdesk', 'splashtop', 'parsec', 'moonlight',
      'tightvnc', 'ultravnc', 'realvnc', 'windows_rdp', 'quick_assist',
      'chrome_remote_desktop', 'connectwise_control', 'dwservice',
    ]) {
      assert.ok(ids.has(required), `Missing registry app: ${required}`);
    }
    assert.ok(APPLICATION_REGISTRY.length >= 14);

    // Accessibility tools & normal Chrome HTTPS 443 must NEVER produce findings
    const benignProcs = [
      { pid: 101, name: 'narrator.exe', path: 'C:\\Windows\\System32\\narrator.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Windows' },
      { pid: 102, name: 'nvda.exe', path: 'C:\\Program Files (x86)\\NVDA\\nvda.exe', signerStatus: 'Valid' },
      { pid: 103, name: 'chrome.exe', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', signerStatus: 'Valid', signerSubject: 'CN=Google LLC' },
    ];
    assert.equal(parseWindowsProcessInspection(benignProcs, [], 9999).length, 0);

    // Renamed remote-access binary carrying vendor PE metadata MUST still match
    const renamedProcs = [
      { pid: 104, name: 'microsoft_helper.exe', path: 'C:\\Users\\test\\Desktop\\microsoft_helper.exe', companyName: 'AnyDesk Software GmbH', signerStatus: 'Valid' },
    ];
    const renamedFindings = parseWindowsProcessInspection(renamedProcs, [], 9999);
    assert.equal(renamedFindings.length, 1);
    assert.equal(renamedFindings[0].appId, 'anydesk');
    assert.equal(renamedFindings[0].check, 'pe_metadata_masquerade');

    const normalNet = '  TCP    192.168.1.10:55210     142.250.190.46:443     ESTABLISHED     103';
    assert.equal(parseNetstatPorts(normalNet, new Map([[103, benignProcs[2]]])).length, 0);
  });

  it('differentiates installed vs running vs confirmed remote sessions across qwinsta and correlated signals', () => {
    const installedOnly = classifyRemoteSessionState({
      installedPrograms: [{ appId: 'anydesk', name: 'AnyDesk' }],
    });
    assert.equal(installedOnly[0].sessionStage, SESSION_STAGES.INSTALLED);
    assert.equal(installedOnly[0].confirmed, false);

    const runningOnly = classifyRemoteSessionState({
      processFindings: [{ appId: 'teamviewer', application: 'TeamViewer', processName: 'TeamViewer.exe', check: 'os_process' }],
    });
    assert.equal(runningOnly[0].sessionStage, SESSION_STAGES.RUNNING);
    assert.equal(runningOnly[0].confirmed, false);

    const qwinstaOut = [
      ' SESSIONNAME       USERNAME                 ID  STATE   TYPE        DEVICE',
      ' services                                    0  Disc',
      '>console           candidate                 1  Active  wdcon',
      ' rdp-tcp#0         helper                    2  Active  rdpwd',
    ].join('\n');
    const qSessions = parseQwinstaOutput(qwinstaOut);
    assert.equal(qSessions.length, 1);

    const confirmed = classifyRemoteSessionState({ qwinstaSessions: qSessions });
    assert.equal(confirmed[0].sessionStage, SESSION_STAGES.SESSION_CONFIRMED);
    assert.equal(confirmed[0].confirmed, true);

    const tracker = new NetworkDeltaTracker();
    const d1 = tracker.diff([{ pid: 1, protocol: 'TCP', localAddress: '0.0.0.0:5900', remoteAddress: '0.0.0.0:0', state: 'LISTENING' }]);
    assert.equal(d1.added.length, 1);
    const d2 = tracker.diff([{ pid: 1, protocol: 'TCP', localAddress: '0.0.0.0:5900', remoteAddress: '0.0.0.0:0', state: 'LISTENING' }]);
    assert.equal(d2.added.length, 0);

    const readiness = evaluateReadiness({
      findings: [{ appId: 'anydesk', processName: 'AnyDesk.exe', check: 'os_process', detail: 'Active' }],
      managedPolicy: { enabled: true, approvedApps: [] },
    });
    assert.equal(readiness.ready, false);
    assert.equal(readiness.incompatibleApps.length, 1);
  });

  it('restricts localhost CORS bridge origins and validates agent upgrade metadata', () => {
    assert.equal(AGENT_VERSION, '2.0.0');
    assert.equal(isAllowedBridgeOrigin('http://localhost:3000'), true);
    assert.equal(isAllowedBridgeOrigin('http://127.0.0.1:47123'), true);
    assert.equal(isAllowedBridgeOrigin('https://examguard-beta.vercel.app'), true);
    assert.equal(isAllowedBridgeOrigin('https://examguard-pr42.vercel.app'), true);
    assert.equal(isAllowedBridgeOrigin('https://evil.example.com'), false);
    assert.equal(isAllowedBridgeOrigin('https://unrelated-app.vercel.app'), false);
    assert.equal(isAllowedBridgeOrigin('https://custom-exam.org', 'https://custom-exam.org/api'), true);
    assert.equal(stopRunningInstallAgent({ installDir: 'C:\\Temp', platform: 'linux' }), false);
  });
});
