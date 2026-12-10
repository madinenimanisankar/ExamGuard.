const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const agentDir = path.resolve(__dirname, '..');
const distDir = path.join(agentDir, 'dist');
const exePath = path.join(distDir, 'examguard-agent.exe');
const issPath = path.join(__dirname, 'examguard-agent.iss');

function findInnoCompiler() {
  const candidates = [
    process.env.ISCC_PATH,
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function main() {
  if (!fs.existsSync(exePath)) {
    console.log('[installer] examguard-agent.exe not found yet — building via npm run build:exe...');
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build:exe'], {
      cwd: agentDir,
      stdio: 'inherit',
    });
  }

  const iscc = findInnoCompiler();
  if (!iscc) {
    console.log('[installer] Inno Setup 6 (ISCC.exe) not found on this machine.');
    console.log(`[installer] Standalone self-installing binary is ready at: ${exePath}`);
    console.log('[installer] Double-clicking examguard-agent.exe automatically installs to %LOCALAPPDATA%\\ExamGuardAgent, registers examguard:// + Startup, and starts listening.');
    console.log(`[installer] To wrap it in an Inno Setup wizard instead, install Inno Setup 6 and run: ISCC.exe "${issPath}"`);
    return;
  }

  execFileSync(iscc, [issPath], { cwd: __dirname, stdio: 'inherit' });
  console.log(`[installer] Built Windows setup installer: ${path.join(distDir, 'ExamGuard-Agent-Setup.exe')}`);
}

main();
