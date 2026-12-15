const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parseWindowsProcessInspection, parseNetstatPorts, parseWindowsServicesAndWindows } = require('../scanner');
const { classifyRemoteSessionState, SESSION_STAGES, parseQwinstaOutput } = require('../sessionDetector');

describe('Controlled Multi-App Detection QA & False-Positive Benchmark', () => {
  it('achieves 100% recall across all 14 remote tools + masquerades and 0% false positives on benign software', () => {
    const t0 = performance.now();

    const remoteScenarios = [
      { id: 'anydesk', proc: { pid: 1001, name: 'AnyDesk.exe', path: 'C:\\Program Files\\AnyDesk\\AnyDesk.exe' } },
      { id: 'teamviewer', proc: { pid: 1002, name: 'TeamViewer.exe', path: 'C:\\Program Files\\TeamViewer\\TeamViewer.exe' } },
      { id: 'rustdesk', proc: { pid: 1003, name: 'rustdesk.exe', path: 'C:\\Program Files\\RustDesk\\rustdesk.exe' } },
      { id: 'splashtop', proc: { pid: 1004, name: 'SRServer.exe', path: 'C:\\Program Files\\Splashtop\\SRServer.exe' } },
      { id: 'parsec', proc: { pid: 1005, name: 'parsecd.exe', path: 'C:\\Program Files\\Parsec\\parsecd.exe' } },
      { id: 'moonlight', proc: { pid: 1006, name: 'sunshine.exe', path: 'C:\\Program Files\\Sunshine\\sunshine.exe' } },
      { id: 'tightvnc', proc: { pid: 1007, name: 'tvnserver.exe', path: 'C:\\Program Files\\TightVNC\\tvnserver.exe' } },
      { id: 'ultravnc', proc: { pid: 1008, name: 'winvnc.exe', path: 'C:\\Program Files\\uvnc\\winvnc.exe' } },
      { id: 'realvnc', proc: { pid: 1009, name: 'vncserver.exe', path: 'C:\\Program Files\\RealVNC\\vncserver.exe' } },
      { id: 'windows_rdp', proc: { pid: 1010, name: 'mstsc.exe', path: 'C:\\Windows\\System32\\mstsc.exe' } },
      { id: 'quick_assist', proc: { pid: 1011, name: 'QuickAssist.exe', path: 'C:\\Windows\\System32\\QuickAssist.exe' } },
      { id: 'chrome_remote_desktop', proc: { pid: 1012, name: 'remoting_host.exe', path: 'C:\\Program Files (x86)\\Google\\Chrome Remote Desktop\\remoting_host.exe' } },
      { id: 'connectwise_control', proc: { pid: 1013, name: 'ScreenConnect.ClientService.exe', path: 'C:\\Program Files\\ScreenConnect\\ScreenConnect.ClientService.exe' } },
      { id: 'dwservice', proc: { pid: 1014, name: 'dwagent.exe', path: 'C:\\Program Files\\DWAgent\\dwagent.exe' } },
      { id: 'scrcpy_mirror', proc: { pid: 1017, name: 'scrcpy.exe', path: 'C:\\Tools\\scrcpy\\scrcpy.exe' } },
      { id: 'zoho_assist', proc: { pid: 1018, name: 'zohoassist.exe', path: 'C:\\Program Files\\ZohoAssist\\zohoassist.exe' } },
      { id: 'goto_resolve', proc: { pid: 1019, name: 'gotoresolve.exe', path: 'C:\\Program Files\\GoTo\\gotoresolve.exe' } },
      { id: 'logmein_rescue', proc: { pid: 1020, name: 'lmiguardiansvc.exe', path: 'C:\\Program Files\\LogMeIn\\lmiguardiansvc.exe' } },
      { id: 'remotepc', proc: { pid: 1021, name: 'remotepc.exe', path: 'C:\\Program Files\\RemotePC\\remotepc.exe' } },
      { id: 'tightvnc', proc: { pid: 1015, name: 'microsoft.exe', path: 'C:\\Users\\cand\\Temp\\microsoft.exe', companyName: 'GlavSoft LLC', originalFilename: 'tvnserver.exe' } },
      { id: 'parsec', proc: { pid: 1016, name: 'svchost.exe', path: 'C:\\Users\\cand\\Temp\\svchost.exe', productName: 'Parsec Cloud', signerStatus: 'Invalid' } },
    ];

    let detected = 0;
    for (const s of remoteScenarios) {
      const hits = parseWindowsProcessInspection([s.proc], [], 9999);
      if (hits.some((h) => h.appId === s.id)) detected += 1;
    }
    const recallPct = (detected / remoteScenarios.length) * 100;
    assert.equal(recallPct, 100, `Expected 100% recall, got ${recallPct}%`);

    const legitimateSet = [
      { pid: 2001, name: 'chrome.exe', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', signerStatus: 'Valid', signerSubject: 'CN=Google LLC' },
      { pid: 2002, name: 'msedge.exe', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Corporation' },
      { pid: 2003, name: 'narrator.exe', path: 'C:\\Windows\\System32\\narrator.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Windows' },
      { pid: 2004, name: 'nvda.exe', path: 'C:\\Program Files (x86)\\NVDA\\nvda.exe', signerStatus: 'Valid' },
      { pid: 2005, name: 'magnify.exe', path: 'C:\\Windows\\System32\\magnify.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Windows' },
      { pid: 2006, name: 'osk.exe', path: 'C:\\Windows\\System32\\osk.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Windows' },
      { pid: 2007, name: 'code.exe', path: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', signerStatus: 'Valid', signerSubject: 'CN=Microsoft Corporation' },
      { pid: 2008, name: 'examguard-agent.exe', path: 'C:\\Users\\cand\\AppData\\Local\\ExamGuardAgent\\examguard-agent.exe' },
    ];
    const benignHits = parseWindowsProcessInspection(legitimateSet, [], 9999);
    const benignNet = parseNetstatPorts(
      '  TCP    192.168.1.50:50211     142.250.190.46:443     ESTABLISHED     2001',
      new Map([[2001, legitimateSet[0]]])
    );
    const benignSvc = parseWindowsServicesAndWindows({
      services: [{ name: 'TermService', displayName: 'Remote Desktop Services', pathName: 'C:\\Windows\\System32\\svchost.exe -k termsvcs' }],
      windows: [{ processName: 'chrome', title: 'Google Search - Google Chrome' }],
    });

    assert.equal(benignHits.length, 0);
    assert.equal(benignNet.length, 0);
    // TermService alone is Windows service discovery, verify session state is NOT confirmed remote session without qwinsta/mstsc
    const benignSession = classifyRemoteSessionState({
      serviceFindings: benignSvc,
      qwinstaSessions: parseQwinstaOutput('>console  cand  1  Active  wdcon'),
    });
    assert.ok(benignSession.every((a) => a.sessionStage !== SESSION_STAGES.SESSION_CONFIRMED));

    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
    assert.ok(elapsedMs < 2000, `Benchmark took too long: ${elapsedMs}ms`);
  });
});
