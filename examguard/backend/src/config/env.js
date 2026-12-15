const path = require('path');
// Load .env from the backend folder regardless of the process working directory
// (works the same for `npm run dev`, Render, and one-off scripts).
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const env = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUrl: process.env.MONGO_URL || 'mongodb://127.0.0.1:27017',
  dbName: process.env.DB_NAME || 'examguard',
  jwtSecret: process.env.JWT_SECRET,
  appBaseUrl: (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  emailProvider: (process.env.EMAIL_PROVIDER || 'console').toLowerCase().trim(),
  emergentEmailKey: process.env.EMERGENT_EMAIL_KEY || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  fromEmail: process.env.FROM_EMAIL || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: process.env.SMTP_PORT || 587,
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  emailFromName: process.env.EMAIL_FROM_NAME || 'ExamGuard',
  emailReplyTo: process.env.EMAIL_REPLY_TO || '',
  redisUrl: process.env.REDIS_URL || '',
  adminEmail: process.env.ADMIN_EMAIL || 'admin@examguard.dev',
  adminPassword: process.env.ADMIN_PASSWORD || 'AdminGuard@2026',
  pythonCmd: process.env.PYTHON_CMD || (process.platform === 'win32' ? 'python' : 'python3'),
  nodeCmd: process.env.NODE_CMD || 'node',
  displayTz: process.env.DISPLAY_TZ || 'Asia/Kolkata',
  agentDownloadWinUrl: process.env.AGENT_DOWNLOAD_WIN_URL || '',
  agentDownloadMacUrl: process.env.AGENT_DOWNLOAD_MAC_URL || '',
  agentDownloadLinuxUrl: process.env.AGENT_DOWNLOAD_LINUX_URL || '',
  aiApiKey: process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '',
  aiProviderUrl: process.env.AI_PROVIDER_URL || 'https://api.openai.com/v1/chat/completions',
  aiModel: process.env.AI_MODEL || 'gpt-4o-mini',
};

const VALID_EMAIL_PROVIDERS = ['console', 'smtp', 'resend', 'brevo'];
if (!VALID_EMAIL_PROVIDERS.includes(env.emailProvider)) {
  console.warn(`[env] Unknown EMAIL_PROVIDER="${env.emailProvider}"; falling back to "console".`);
  env.emailProvider = 'console';
}
if (env.emailProvider === 'smtp' && (!env.smtpHost || !env.smtpUser || !env.smtpPass)) {
  console.warn('[env] EMAIL_PROVIDER=smtp is missing SMTP_HOST, SMTP_USER, or SMTP_PASS.');
}
if (env.emailProvider === 'brevo' && (!env.brevoApiKey || !env.fromEmail)) {
  console.warn('[env] EMAIL_PROVIDER=brevo requires BREVO_API_KEY and FROM_EMAIL.');
}
if (env.emailProvider === 'resend' && !env.resendApiKey && !env.emergentEmailKey) {
  console.warn('[env] EMAIL_PROVIDER=resend requires RESEND_API_KEY (or EMERGENT_EMAIL_KEY).');
}

if (!env.jwtSecret || env.jwtSecret.length < 24) {
  console.error('[env] JWT_SECRET is missing or too short. Set it in backend/.env (64 random hex chars).');
  process.exit(1);
}

module.exports = env;
