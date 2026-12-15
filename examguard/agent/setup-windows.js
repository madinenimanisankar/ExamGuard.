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

function stopRunningInstallAgent({
  installDir,
  agentPort = parseInt(process.env.AGENT_PORT || '47123', 10),
  currentPid = process.pid,
  platform = process.platform,
  logger = console,
}) {
  if (platform !== 'win32') return false;
  const normalizedDir = path.resolve(installDir).replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `try { Invoke-WebRequest -Uri 'http://127.0.0.1:${agentPort}/shutdown' -Method Post -TimeoutSec 1 -UseBasicParsing | Out-Null } catch {}`,
    'Start-Sleep -Milliseconds 250',
    `$procs = Get-CimInstance Win32_Process -Filter "Name='examguard-agent.exe'" | Where-Object { $_.ProcessId -ne ${Number(currentPid)} -and ($_.ExecutablePath -like '${normalizedDir}*' -or -not $_.ExecutablePath) }`,
    'foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force }',
    'Start-Sleep -Milliseconds 350',
  ].join('; ');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: 'pipe',
      timeout: 5000,
      windowsHide: true,
    });
    return true;
  } catch (err) {
    logger.warn?.(`[setup] Previous agent shutdown check returned non-zero: ${err.message}`);
    return false;
  }
}

function copyBinaryWithRetry(src, dst, retries = 5, delayMs = 250) {
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      fs.copyFileSync(src, dst);
      return { copied: true, upgraded: attempt > 0 };
    } catch (err) {
      lastErr = err;
      // Busy-wait briefly between retries because Windows releases EXE file locks asynchronously after Stop-Process.
      const until = Date.now() + delayMs;
      while (Date.now() < until) { /* spin wait */ }
    }
  }
  return { copied: false, error: lastErr };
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
      stopRunningInstallAgent({ installDir, logger });
      const copyRes = copyBinaryWithRetry(src, dst, 6, 300);
      if (!copyRes.copied) {
        if (fs.existsSync(dst)) {
          logger.warn?.(`[setup] Could not overwrite locked binary at ${dst}; running from ${src}`);
          exePath = src;
        } else {
          logger.warn?.(`[setup] Could not copy binary to ${dst}: ${copyRes.error?.message}`);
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

module.exports = {
  defaultWindowsInstallDir,
  buildRegistryCommands,
  stopRunningInstallAgent,
  installWindowsAt,
  installWindows,
};
