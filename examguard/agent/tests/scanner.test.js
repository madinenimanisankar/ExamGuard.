const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseWindowsTasklistCsv,
  parseLinuxPsOutput,
  parseNetstatPorts,
  parseWindowsEnvironmentCheck,
} = require('../scanner');
const { parseDeepLinkUri, parseArgs, shouldAutoSelfInstall } = require('../index');
const { buildRegistryCommands } = require('../setup-windows');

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
});
