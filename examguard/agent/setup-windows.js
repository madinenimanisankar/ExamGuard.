// One-time per-user Windows setup (no Administrator privileges required):
// 1. Registers `examguard://` custom URI protocol so browsers can launch & pair the agent automatically.
// 2. Creates a silent VBScript launcher and registers Windows Startup (`HKCU\...\Run\ExamGuardAgent`)
//    so the agent listens silently on http://127.0.0.1:47123 after login without any terminal window.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

function defaultWindowsInstallDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'ExamGuardAgent');
}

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

function installWindowsAt({
  installDir,
  exeSourcePath,
  nodePath = process.execPath,
  spawnBackground = true,
  logger = console,
}) {
  if (process.platform !== 'win32') {
    logger.log('Windows registration skipped (current OS is not win32).');
    return { skipped: true };
  }

  fs.mkdirSync(installDir, { recursive: true });
  let exePath = path.join(installDir, 'examguard-agent.exe');
  if (exeSourcePath && fs.existsSync(exeSourcePath)) {
    const src = path.resolve(exeSourcePath);
    const dst = path.resolve(exePath);
    if (src.toLowerCase() !== dst.toLowerCase()) {
      try {
        fs.copyFileSync(src, dst);
      } catch (err) {
        // If destination is locked by an existing running instance, fall back cleanly to source path.
        if (fs.existsSync(dst)) {
          exePath = dst;
        } else {
          logger.warn?.(`[setup] Could not copy binary to ${dst}: ${err.message}`);
          exePath = src;
        }
      }
    }
  } else {
    const repoExe = path.join(installDir, 'dist', 'examguard-agent.exe');
    if (fs.existsSync(repoExe)) exePath = repoExe;
  }

  const cfg = buildRegistryCommands({ agentDir: installDir, exePath, nodePath });

  const vbsBody = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.CurrentDirectory = "${installDir.replace(/"/g, '""')}"`,
    `WshShell.Run "${cfg.bgCmd.replace(/"/g, '""')}", 0, False`,
  ].join('\r\n');
  fs.writeFileSync(cfg.vbsPath, vbsBody, 'utf8');

  for (const args of [...cfg.protocolCommands, ...cfg.startupCommands]) {
    execFileSync('reg', args, { stdio: 'pipe' });
  }

  if (spawnBackground) {
    try {
      const child = spawn('wscript.exe', ['//B', '//NoLogo', cfg.vbsPath], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch { /* ignore */ }
  }

  logger.log('[setup] Registered examguard:// deep-link handler & Windows Startup background service.');
  logger.log(`[setup] Install dir: ${installDir} (${cfg.useExe ? 'Packaged examguard-agent.exe' : 'Node.js index.js'})`);
  return { skipped: false, installDir, exePath, useExe: cfg.useExe };
}

function installWindows() {
  const agentDir = __dirname;
  const repoExe = path.join(agentDir, 'dist', 'examguard-agent.exe');
  return installWindowsAt({
    installDir: agentDir,
    exeSourcePath: fs.existsSync(repoExe) ? repoExe : null,
    nodePath: process.execPath,
  });
}

if (require.main === module) {
  installWindows();
}

module.exports = { defaultWindowsInstallDir, buildRegistryCommands, installWindowsAt, installWindows };
