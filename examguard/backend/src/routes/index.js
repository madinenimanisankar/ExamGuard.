const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const auth = require('../controllers/authController');
const exams = require('../controllers/examController');
const questions = require('../controllers/questionController');
const questionBank = require('../controllers/questionBankController');
const invitations = require('../controllers/invitationController');
const attempts = require('../controllers/attemptController');
const security = require('../controllers/securityController');
const agent = require('../controllers/agentController');
const remoteAccess = require('../controllers/remoteAccessController');
const results = require('../controllers/resultController');
const admin = require('../controllers/adminController');
const intelligence = require('../controllers/intelligenceController');
const eventQueue = require('../services/eventQueue');
const securityBus = require('../services/securityBus');
const redis = require('../services/redisClient');
const { requireAuth, requireAgentAuth, requireRole, requireHr, scopedExam } = require('../middleware/auth');

// Campus/NAT-safe rate limiters: key by userId when authenticated, or ip+email on auth.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: parseInt(process.env.AUTH_RATE_LIMIT || '1500', 10),
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').toLowerCase().trim();
    return email ? `${req.ip}:${email}` : req.ip;
  },
  standardHeaders: true,
  legacyHeaders: false,
});
const eventLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 240,
  keyGenerator: (req) => String(req.user?._id || req.ip),
  standardHeaders: true,
  legacyHeaders: false,
});

let shuttingDown = false;
router.setShuttingDown = (v) => { shuttingDown = v; };

router.get('/health', (req, res) => res.json({ ok: true, service: 'examguard-api' }));
router.get('/ready', async (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const redisReady = redis.isEnabled() ? await redis.ping().catch(() => false) : null;
  const ok = !shuttingDown && dbReady && (redisReady === null || redisReady === true);
  res.status(ok ? 200 : 503).json({
    ok,
    db: dbReady ? 'connected' : 'disconnected',
  });
});

// ---- Authentication ----
router.post('/auth/company/register', authLimiter, auth.registerCompany);
router.post('/auth/company/verify-email', authLimiter, auth.verifyEmail);
router.post('/auth/candidate/register', authLimiter, auth.candidateRegister);
router.post('/auth/login', authLimiter, auth.login);
router.post('/auth/refresh', authLimiter, auth.refresh);
router.post('/auth/logout', auth.logout);
router.post('/auth/logout-all', requireAuth, auth.logoutAll);
router.get('/auth/me', requireAuth, auth.me);
router.post('/auth/forgot-password', authLimiter, auth.forgotPassword);
router.post('/auth/reset-password', authLimiter, auth.resetPassword);
router.post('/auth/resend-verification', requireAuth, auth.resendVerification);
router.post('/auth/candidate/accept-invitation', requireAuth, auth.acceptInvitation);

// ---- Public invitation lookup ----
router.get('/invitations/lookup/:token', authLimiter, invitations.lookup);

// ---- HR: examinations ----
router.get('/exams', requireAuth, requireHr, exams.list);
router.post('/exams', requireAuth, requireHr, exams.create);
router.use('/exams/:examId', requireAuth, requireHr, scopedExam);
router.get('/exams/:examId', exams.getOne);
router.put('/exams/:examId', exams.update);
router.delete('/exams/:examId', exams.remove);
router.post('/exams/:examId/publish', exams.publish);
router.post('/exams/:examId/close', exams.close);
router.put('/exams/:examId/monitoring', exams.updateMonitoring);
router.get('/exams/:examId/stats', exams.stats);

// ---- HR: questions ----
router.get('/exams/:examId/questions', questions.listForExam);
router.post('/exams/:examId/questions', questions.create);
router.put('/exams/:examId/questions/reorder', questions.reorder);
router.put('/exams/:examId/questions/:id', questions.update);
router.delete('/exams/:examId/questions/:id', questions.remove);

// ---- HR: bulk import & company question bank ----
router.post('/exams/:examId/questions/bulk-import', questionBank.bulkImport);
router.post('/exams/:examId/questions/from-bank', questionBank.addFromBank);
router.post('/exams/:examId/questions/to-bank', questionBank.addToBankFromExam);
router.get('/question-bank', requireAuth, requireHr, questionBank.listBank);
router.post('/question-bank', requireAuth, requireHr, questionBank.createBankQuestion);
router.put('/question-bank/:id', requireAuth, requireHr, questionBank.updateBankQuestion);
router.delete('/question-bank/:id', requireAuth, requireHr, questionBank.deleteBankQuestion);

// ---- HR: invitations ----
router.post('/exams/:examId/invitations', invitations.send);
router.get('/exams/:examId/invitations', invitations.list);
router.post('/exams/:examId/invitations/resend-failed', invitations.resendFailed);
router.post('/exams/:examId/invitations/:id/link', invitations.mintLink);
router.post('/exams/:examId/invitations/:id/resend', invitations.resend);
router.post('/exams/:examId/invitations/:id/revoke', invitations.revoke);

// ---- HR: security monitoring ----
// Layer A/C: candidate browser events
router.post('/security/events', requireAuth, requireRole('candidate'), eventLimiter, security.postEvent);
router.post('/security/events/batch', requireAuth, requireRole('candidate'), eventLimiter, security.postBatch);
router.get('/security/stream', requireAuth, requireHr, security.stream);
router.get('/security/alerts', requireAuth, requireHr, security.alerts);
router.get('/security/alerts/export', requireAuth, requireHr, security.exportAlerts);
router.post('/security/alerts/bulk-review', requireAuth, requireHr, security.bulkReview);
router.get('/security/alerts/:id', requireAuth, requireHr, security.alertDetail);
router.post('/security/alerts/:id/review', requireAuth, requireHr, security.review);
router.get('/security/sessions', requireAuth, requireHr, security.sessions);
router.get('/security/sessions/:sessionId/events', requireAuth, requireHr, security.sessionEvents);
router.get('/security/sessions/:sessionId/media', requireAuth, requireHr, security.sessionMedia);
router.post('/security/sessions/:sessionId/warn', requireAuth, requireHr, security.warnSession);
router.post('/security/sessions/:sessionId/terminate', requireAuth, requireHr, security.terminateSession);
router.post('/security/sessions/:sessionId/extend', requireAuth, requireHr, security.extendSession);

// ---- Results ----
router.get('/results/exams/:examId', requireAuth, requireHr, scopedExam, results.forExam);
router.get('/results/exams/:examId/csv', requireAuth, requireHr, scopedExam, results.csv);
router.put('/results/exams/:examId/release', requireAuth, requireHr, scopedExam, results.release);
router.put('/results/submissions/:submissionId', requireAuth, requireHr, results.scoreSubmission);
router.get('/results/sessions/:sessionId', requireAuth, requireHr, results.forSession);

// ---- Candidate attempts ----
router.post('/attempts/:examId/start', requireAuth, requireRole('candidate'), attempts.start);
router.get('/attempts/session/:id', requireAuth, requireRole('candidate'), attempts.getSession);
router.get('/attempts/session/:id/stream', requireAuth, requireRole('candidate'), attempts.stream);
router.get('/attempts/session/:id/agent-status', requireAuth, requireRole('candidate'), attempts.agentStatus);
router.post('/attempts/session/:id/agent-token', requireAuth, requireRole('candidate'), attempts.agentToken);
router.put('/attempts/session/:id/answers', requireAuth, requireRole('candidate'), attempts.saveAnswer);
router.post('/attempts/session/:id/sync-offline', requireAuth, requireRole('candidate'), attempts.syncOffline);
router.post('/attempts/session/:id/adaptive-next', requireAuth, requireRole('candidate'), attempts.adaptiveNext);
router.post('/attempts/session/:id/run-code', requireAuth, requireRole('candidate'), eventLimiter, attempts.runCode);
router.post('/attempts/session/:id/media/presign', requireAuth, requireRole('candidate'), attempts.presignMedia);
router.post('/attempts/session/:id/media', requireAuth, requireRole('candidate'), attempts.saveMedia);
router.post('/attempts/session/:id/next-section', requireAuth, requireRole('candidate'), attempts.nextSection);
router.post('/attempts/session/:id/submit', requireAuth, requireRole('candidate'), attempts.submit);
router.get('/attempts/my', requireAuth, requireRole('candidate'), attempts.myRegistrations);
router.get('/attempts/my-result/:examId', requireAuth, requireRole('candidate'), attempts.myResult);

// ---- Desktop Companion Agent (downloadable installers & signed telemetry) ----
router.get('/agent/installer-info', agent.installerInfo);
router.get('/agent/download/:platform', agent.downloadInstaller);
router.get('/agent/config', requireAgentAuth, agent.config);
router.post('/agent/heartbeat', requireAgentAuth, agent.heartbeat);
router.post('/agent/telemetry', eventLimiter, requireAgentAuth, agent.telemetry);
router.post('/agent/security-events', eventLimiter, requireAgentAuth, agent.securityEvents);

// ---- Remote Assistance Security Console (Admin + company-scoped HR) ----
router.get('/admin/security/remote-access', requireAuth, requireRole('admin', 'hr'), remoteAccess.list);
router.get('/admin/security/remote-access/summary', requireAuth, requireRole('admin', 'hr'), remoteAccess.summary);
router.get('/admin/security/remote-access/export', requireAuth, requireRole('admin', 'hr'), remoteAccess.exportCsv);
router.get('/admin/security/remote-access/:incidentId', requireAuth, requireRole('admin', 'hr'), remoteAccess.detail);
router.patch('/admin/security/remote-access/:incidentId/review', requireAuth, requireRole('admin', 'hr'), remoteAccess.review);

// ---- Layer A Browser Extension Ingestion ----
router.post('/security/extension/events', requireAuth, requireRole('candidate'), eventLimiter, intelligence.extensionEvents);
router.post('/security/extension/heartbeat', requireAuth, requireRole('candidate'), intelligence.extensionHeartbeat);

// ---- ExamGuard 2.0: AI Investigation Copilot, Digital Forensics, Collusion & Skill Intelligence ----
router.get('/intelligence/investigations', requireAuth, requireRole('hr', 'admin'), intelligence.listInvestigations);
router.post('/intelligence/sessions/:sessionId/investigate', requireAuth, requireRole('hr', 'admin'), intelligence.investigateSession);
router.patch('/intelligence/investigations/:id/review', requireAuth, requireRole('hr', 'admin'), intelligence.reviewInvestigation);

router.get('/forensics/sessions/:sessionId', requireAuth, requireRole('hr', 'admin'), intelligence.sessionForensics);
router.get('/forensics/sessions/:sessionId/export', requireAuth, requireRole('hr', 'admin'), intelligence.exportForensics);
router.patch('/forensics/sessions/:sessionId/outcome', requireAuth, requireRole('hr'), intelligence.recordForensicOutcome);

router.post('/intelligence/exams/:examId/collusion/analyze', requireAuth, requireHr, intelligence.analyzeCollusion);
router.get('/intelligence/exams/:examId/collusion', requireAuth, requireHr, intelligence.listCollusions);
router.patch('/intelligence/collusions/:id/review', requireAuth, requireHr, intelligence.reviewCollusion);
router.post('/intelligence/code-similarity', requireAuth, requireHr, intelligence.compareCodePair);

router.get('/intelligence/sessions/:sessionId/skills', requireAuth, requireHr, intelligence.sessionSkillReport);
router.get('/intelligence/exams/:examId/skills', requireAuth, requireHr, intelligence.examSkillSummary);

// ---- Enterprise Organisation Management ----
router.get('/company/enterprise', requireAuth, requireHr, intelligence.orgOverview);
router.post('/company/groups', requireAuth, requireHr, intelligence.createCandidateGroup);
router.post('/company/templates', requireAuth, requireHr, intelligence.saveExamTemplate);
router.post('/company/hr-members', requireAuth, requireHr, intelligence.inviteHrMember);

// ---- Platform admin ----
router.get('/admin/overview', requireAuth, requireRole('admin'), admin.overview);
router.get('/admin/companies', requireAuth, requireRole('admin'), admin.companies);
router.get('/admin/companies/:id', requireAuth, requireRole('admin'), admin.companyDetail);
router.post('/admin/companies/:id/verify', requireAuth, requireRole('admin'), admin.verifyCompany);
router.get('/admin/users', requireAuth, requireRole('admin'), admin.users);
router.get('/admin/users/:id', requireAuth, requireRole('admin'), admin.userDetail);
router.patch('/admin/users/:id/status', requireAuth, requireRole('admin'), admin.updateUserStatus);
router.patch('/admin/users/:id/role', requireAuth, requireRole('admin'), admin.updateUserRole);
router.post('/admin/users/:id/revoke-sessions', requireAuth, requireRole('admin'), admin.revokeUserSessions);
router.get('/admin/exams', requireAuth, requireRole('admin'), admin.exams);
router.get('/admin/exams/:examId/report', requireAuth, requireRole('admin'), admin.examReport);
router.get('/admin/audit-logs', requireAuth, requireRole('admin'), admin.auditLogs);
router.get('/admin/alerts', requireAuth, requireRole('admin'), admin.alertsOverview);
router.get('/admin/system-health', requireAuth, requireRole('admin'), admin.systemHealth);

module.exports = router;
