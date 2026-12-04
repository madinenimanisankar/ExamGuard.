// One-time per-user Windows setup (no Administrator privileges required):
// 1. Registers `examguard://` custom URI protocol so browsers can launch & pair the agent automatically.
// 2. Creates a silent VBScript launcher and registers Windows Startup (`HKCU\...\Run\ExamGuardAgent`)
//    so the agent listens silently on http://127.0.0.1:47123 after login without any terminal window.
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

function buildRegistryCommands({ agentDir, exePath, nodePath }) {
  const indexPath = path.join(agentDir, 'index.js');
  const useExe = Boolean(exePath && fs.existsSync(exePath));
  const targetCmd = useExe
    ? `"${exePath}" "%1"`
    : `"${nodePath}" "${indexPath}" "%1"`;
  const vbsPath = path.join(agentDir, 'run-hidden.vbs');
  const bgCmd = useExe
    ? `"${exePath}" --background`
    : `"${nodePath}" "${indexPath}" --background`;

  return {
    useExe,
    targetCmd,
    vbsPath,
    bgCmd,
    protocolCommands: [
      ['add', 'HKCU\\Software\\Classes\\examguard', '/ve', '/d', 'URL:ExamGuard Companion Protocol', '/f'],
      ['add', 'HKCU\\Software\\Classes\\examguard', '/v', 'URL Protocol', '/d', '', '/f'],
      ['add', 'HKCU\\Software\\Classes\\examguard\\shell\\open\\command', '/ve', '/d', targetCmd, '/f'],
    ],
    startupCommands: [
      ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'ExamGuardAgent', '/d', `wscript.exe //B //NoLogo "${vbsPath}"`, '/f'],
    ],
  };
}

function installWindows() {
  if (process.platform !== 'win32') {
    console.log('Windows registration skipped (current OS is not win32).');
    return;
  }

  const agentDir = __dirname;
  const exePath = path.join(agentDir, 'dist', 'examguard-agent.exe');
  const cfg = buildRegistryCommands({ agentDir, exePath, nodePath: process.execPath });

  const vbsBody = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.CurrentDirectory = "${agentDir.replace(/"/g, '""')}"`,
    `WshShell.Run "${cfg.bgCmd.replace(/"/g, '""')}", 0, False`,
  ].join('\r\n');
  fs.writeFileSync(cfg.vbsPath, vbsBody, 'utf8');

  for (const args of [...cfg.protocolCommands, ...cfg.startupCommands]) {
    execFileSync('reg', args, { stdio: 'inherit' });
  }

  // Start the background listener immediately if not already listening
  try {
    const child = spawn('wscript.exe', ['//B', '//NoLogo', cfg.vbsPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  } catch { /* ignore */ }

  console.log('[setup] Registered examguard:// deep-link handler & Windows Startup background service.');
  console.log(`[setup] Mode: ${cfg.useExe ? 'Packaged examguard-agent.exe' : 'Node.js index.js'}`);
}

if (require.main === module) {
  installWindows();
}

module.exports = { buildRegistryCommands, installWindows };
