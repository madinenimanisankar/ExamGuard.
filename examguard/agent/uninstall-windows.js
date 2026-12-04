const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform === 'win32') {
  try { execFileSync('reg', ['delete', 'HKCU\\Software\\Classes\\examguard', '/f'], { stdio: 'inherit' }); } catch { /* ignore */ }
  try { execFileSync('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'ExamGuardAgent', '/f'], { stdio: 'inherit' }); } catch { /* ignore */ }
  const vbsPath = path.join(__dirname, 'run-hidden.vbs');
  if (fs.existsSync(vbsPath)) fs.unlinkSync(vbsPath);
  console.log('[uninstall] Removed examguard:// protocol handler and Windows Startup entry.');
}
