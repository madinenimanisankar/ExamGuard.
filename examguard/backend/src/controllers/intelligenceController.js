const bcrypt = require('bcrypt');
const Company = require('../models/Company');
const User = require('../models/User');
const Exam = require('../models/Exam');
const ExamSession = require('../models/ExamSession');
const SecurityAlert = require('../models/SecurityAlert');
const BrowserExtensionHeartbeat = require('../models/BrowserExtensionHeartbeat');
const AIInvestigation = require('../models/AIInvestigation');
const CollusionAlert = require('../models/CollusionAlert');
const CandidateSkillReport = require('../models/CandidateSkillReport');
const eventQueue = require('../services/eventQueue');
const remoteRisk = require('../services/remoteAssistanceRiskEngine');
const forensicsService = require('../services/forensicsService');
const aiInvestigationService = require('../services/aiInvestigationService');
const collusionService = require('../services/collusionService');
const skillIntelligenceService = require('../services/skillIntelligenceService');
const { HttpError, asyncHandler, logAuditAsync, logAudit } = require('../utils/helpers');

// ---- Layer A: Browser Extension Events & Heartbeat ----
exports.extensionEvents = asyncHandler(async (req, res) => {
  const { sessionId, domain, urlHost, tabTitle, occurredAt } = req.body || {};
  if (!sessionId || !domain) throw new HttpError(400, 'sessionId and domain are required');

  const session = await ExamSession.findById(sessionId);
  if (!session || String(session.candidateId) !== String(req.user._id)) {
    throw new HttpError(404, 'Exam session not found');
  }
  if (session.status !== 'active') return res.json({ ok: true, ignored: 'session not active' });

  const exam = await Exam.findById(session.examId).select('_id companyId status monitoring').lean();
  if (!exam || exam.status !== 'published') return res.json({ ok: true, ignored: 'exam not active' });

  const ts = occurredAt ? new Date(occurredAt) : new Date();
  await eventQueue.enqueue({
    exam,
    session,
    items: [
      {
        type: 'remote_site_access',
        source: 'extension',
        meta: {
          check: 'browser_extension_domain',
          domain: String(domain).slice(0, 120),
          urlHost: String(urlHost || domain).slice(0, 120),
          detail: `Remote-assistance domain accessed (${String(urlHost || domain).slice(0, 80)})`,
          tabTitle: String(tabTitle || '').slice(0, 120),
        },
        occurredAt: Number.isNaN(ts.getTime()) ? new Date() : ts,
      },
    ],
  });

  await remoteRisk.ingestAgentFindings({
    exam,
    session,
    findings: [
      {
        appId: String(domain).toLowerCase().replace(/[^a-z0-9]/g, '_'),
        application: `Web Remote Tool (${String(domain).slice(0, 60)})`,
        category: 'browser_remote',
        processName: String(urlHost || domain).slice(0, 120),
        check: 'browser_extension_domain',
        detail: `Extension detected active remote-access domain ${String(urlHost || domain).slice(0, 100)}`,
        confidence: 0.9,
      },
    ],
    observedAt: new Date(),
  });

  res.status(202).json({ ok: true, recorded: true });
});

exports.extensionHeartbeat = asyncHandler(async (req, res) => {
  const { sessionId, extensionVersion } = req.body || {};
  if (!sessionId) throw new HttpError(400, 'sessionId is required');

  const session = await ExamSession.findById(sessionId).select('_id examId candidateId status').lean();
  if (!session || String(session.candidateId) !== String(req.user._id)) {
    throw new HttpError(404, 'Exam session not found');
  }
  if (session.status !== 'active') return res.json({ ok: true, active: false });

  const exam = await Exam.findById(session.examId).select('_id companyId').lean();
  if (!exam) throw new HttpError(404, 'Exam not found');

  await BrowserExtensionHeartbeat.findOneAndUpdate(
    { sessionId: session._id },
    {
      $set: {
        examId: exam._id,
        companyId: exam.companyId,
        candidateId: req.user._id,
        extensionVersion: String(extensionVersion || '2.0.0').slice(0, 40),
        lastSeenAt: new Date(),
      },
    },
    { upsert: true }
  );
  res.json({ ok: true, active: true, serverNow: new Date() });
});

// ---- AI Investigation Copilot ----
exports.listInvestigations = asyncHandler(async (req, res) => {
  const filter = req.user.role === 'admin' ? {} : { companyId: req.user.companyId };
  if (req.query.examId) filter.examId = req.query.examId;
  if (req.query.status) filter['outcome.status'] = String(req.query.status);

  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));

  const [investigations, total] = await Promise.all([
    AIInvestigation.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('candidateId', 'name email')
      .populate('examId', 'title')
      .lean(),
    AIInvestigation.countDocuments(filter),
  ]);

  res.json({
    investigations,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

exports.investigateSession = asyncHandler(async (req, res) => {
  const companyId = req.user.role === 'admin'
    ? (await ExamSession.findById(req.params.sessionId).populate('examId', 'companyId').lean())?.examId?.companyId
    : req.user.companyId;
  if (!companyId) throw new HttpError(404, 'Session not found');

  const investigation = await aiInvestigationService.investigateSession({
    sessionId: req.params.sessionId,
    companyId,
  });
  logAuditAsync(req, 'intelligence.ai_investigate', { targetType: 'session', targetId: req.params.sessionId });
  res.json({ investigation });
});

exports.reviewInvestigation = asyncHandler(async (req, res) => {
  const { status, note } = req.body || {};
  if (!['pending_review', ...forensicsService.VALID_FORENSIC_OUTCOMES].includes(status)) {
    throw new HttpError(400, 'Invalid investigation outcome status');
  }
  const filter = req.user.role === 'admin'
    ? { _id: req.params.id }
    : { _id: req.params.id, companyId: req.user.companyId };
  const doc = await AIInvestigation.findOne(filter);
  if (!doc) throw new HttpError(404, 'AI Investigation not found');

  doc.outcome = {
    status,
    note: String(note || '').trim().slice(0, 1000),
    decidedBy: req.user._id,
    decidedByEmail: req.user.email,
    decidedAt: new Date(),
  };
  await doc.save();
  await logAudit(req, 'intelligence.investigation_outcome', {
    targetType: 'session',
    targetId: doc.sessionId,
    meta: { status, note: doc.outcome.note },
  });
  res.json({ investigation: doc });
});

// ---- Digital Examination Forensics ----
exports.sessionForensics = asyncHandler(async (req, res) => {
  const sess = await ExamSession.findById(req.params.sessionId).select('_id examId').lean();
  if (!sess) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findById(sess.examId).select('companyId').lean();
  const companyId = req.user.role === 'admin' ? exam?.companyId : req.user.companyId;
  if (!exam || String(exam.companyId) !== String(companyId)) throw new HttpError(404, 'Session not found');

  const data = await forensicsService.getSessionForensics(req.params.sessionId, companyId);
  await logAudit(req, 'forensics.timeline_view', { targetType: 'session', targetId: req.params.sessionId });
  res.json(data);
});

exports.exportForensics = asyncHandler(async (req, res) => {
  const sess = await ExamSession.findById(req.params.sessionId).select('_id examId').lean();
  if (!sess) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findById(sess.examId).select('companyId').lean();
  const companyId = req.user.role === 'admin' ? exam?.companyId : req.user.companyId;
  if (!exam || String(exam.companyId) !== String(companyId)) throw new HttpError(404, 'Session not found');

  const data = await forensicsService.getSessionForensics(req.params.sessionId, companyId);
  await logAudit(req, 'forensics.export', { targetType: 'session', targetId: req.params.sessionId });

  if (req.query.format === 'csv') {
    const csv = forensicsService.formatForensicCsv(data);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="forensics-${req.params.sessionId}.csv"`);
    return res.send(csv);
  }
  res.json(data);
});

exports.recordForensicOutcome = asyncHandler(async (req, res) => {
  const { status, note } = req.body || {};
  if (!forensicsService.VALID_FORENSIC_OUTCOMES.includes(status)) {
    throw new HttpError(400, 'Invalid forensic outcome classification');
  }
  const sess = await ExamSession.findById(req.params.sessionId).select('_id examId').lean();
  if (!sess) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: sess.examId, companyId: req.user.companyId }).select('_id').lean();
  if (!exam) throw new HttpError(404, 'Session not found');

  const mappedAlertStatus =
    status === 'confirmed_violation'
      ? 'resolved'
      : status === 'requires_further_investigation'
        ? 'under_review'
        : 'inconclusive';

  await SecurityAlert.updateMany(
    { sessionId: sess._id, companyId: req.user.companyId },
    {
      $set: { status: mappedAlertStatus, 'review.decision': `${status}: ${String(note || '').slice(0, 300)}`, 'review.reviewedBy': req.user._id, 'review.reviewedAt': new Date() },
      $push: { 'review.notes': { text: `[Forensic Outcome: ${status}] ${String(note || '').slice(0, 500)}`, by: req.user.email, at: new Date() } },
    }
  );
  await AIInvestigation.updateOne(
    { sessionId: sess._id, companyId: req.user.companyId },
    { $set: { outcome: { status, note: String(note || '').slice(0, 1000), decidedBy: req.user._id, decidedByEmail: req.user.email, decidedAt: new Date() } } }
  );
  await logAudit(req, 'forensics.outcome_recorded', {
    targetType: 'session',
    targetId: sess._id,
    meta: { status, note: String(note || '').slice(0, 300) },
  });
  res.json({ ok: true, status });
});

// ---- Collusion & Code Similarity ----
exports.analyzeCollusion = asyncHandler(async (req, res) => {
  const [findings, examOwned] = await Promise.all([
    collusionService.analyzeExamCollusion({
      examId: req.params.examId,
      companyId: req.user.companyId,
    }),
    Exam.exists({ _id: req.params.examId, companyId: req.user.companyId }),
  ]);
  const sessionCount = examOwned ? await ExamSession.countDocuments({ examId: req.params.examId }) : 0;
  logAuditAsync(req, 'intelligence.collusion_analyze', { targetType: 'exam', targetId: req.params.examId, meta: { count: findings.length, sessionCount } });
  res.json({ ok: true, analyzed: true, sessionCount, collusions: findings });
});

exports.listCollusions = asyncHandler(async (req, res) => {
  const filter = { examId: req.params.examId, companyId: req.user.companyId };
  const [collusions, examOwned] = await Promise.all([
    CollusionAlert.find(filter).sort({ similarityScore: -1 }).limit(100).lean(),
    Exam.exists({ _id: req.params.examId, companyId: req.user.companyId }),
  ]);
  const sessionCount = examOwned ? await ExamSession.countDocuments({ examId: req.params.examId }) : 0;
  res.json({ collusions, sessionCount });
});

exports.reviewCollusion = asyncHandler(async (req, res) => {
  const { status, note } = req.body || {};
  if (!['new', 'under_review', 'confirmed_violation', 'inconclusive', 'false_positive'].includes(status)) {
    throw new HttpError(400, 'Invalid collusion review status');
  }
  const doc = await CollusionAlert.findOneAndUpdate(
    { _id: req.params.id, companyId: req.user.companyId },
    { $set: { status, reviewNote: String(note || '').slice(0, 500), reviewedBy: req.user._id, reviewedAt: new Date() } },
    { new: true }
  );
  if (!doc) throw new HttpError(404, 'Collusion alert not found');
  logAuditAsync(req, 'intelligence.collusion_review', { targetType: 'exam', targetId: doc.examId, meta: { status } });
  res.json({ collusion: doc });
});

exports.compareCodePair = asyncHandler(async (req, res) => {
  const { codeA, codeB } = req.body || {};
  const result = collusionService.computeCodeSimilarity(codeA || '', codeB || '');
  res.json({
    ...result,
    note: 'Normalised token 4-gram Jaccard similarity. Common boilerplate/algorithms can score similarly without collusion.',
  });
});

// ---- Candidate Skill Intelligence ----
exports.sessionSkillReport = asyncHandler(async (req, res) => {
  const report = await skillIntelligenceService.generateSessionSkillReport({
    sessionId: req.params.sessionId,
    companyId: req.user.companyId,
  });
  res.json({ report });
});

exports.examSkillSummary = asyncHandler(async (req, res) => {
  const exam = await Exam.findOne({ _id: req.params.examId, companyId: req.user.companyId }).select('_id title skillCriteria').lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  const sessions = await ExamSession.find({ examId: exam._id }).select('_id').limit(100).lean();
  await Promise.all(
    sessions.map((s) => skillIntelligenceService.generateSessionSkillReport({ sessionId: s._id, companyId: req.user.companyId }))
  );
  const reports = await CandidateSkillReport.find({ examId: exam._id, companyId: req.user.companyId })
    .populate('candidateId', 'name email')
    .sort({ accuracyPct: -1 })
    .limit(100)
    .lean();
  res.json({ exam, reports });
});

// ---- Enterprise Organisation Management ----
exports.orgOverview = asyncHandler(async (req, res) => {
  const [company, members, recentAudit] = await Promise.all([
    Company.findById(req.user.companyId).lean(),
    User.find({ companyId: req.user.companyId, role: 'hr' }).select('name email role status emailVerified createdAt').lean(),
    // Show audits performed by org HR users
    Exam.find({ companyId: req.user.companyId }).select('_id title status createdAt').sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  res.json({ company, members, recentExams: recentAudit });
});

exports.createCandidateGroup = asyncHandler(async (req, res) => {
  const { name, emails } = req.body || {};
  if (!name || !String(name).trim()) throw new HttpError(400, 'Group name is required');
  const cleanEmails = String(emails || '')
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e));
  if (cleanEmails.length === 0) throw new HttpError(400, 'Provide at least one valid email address');

  const company = await Company.findByIdAndUpdate(
    req.user.companyId,
    { $push: { candidateGroups: { name: String(name).trim().slice(0, 80), emails: [...new Set(cleanEmails)] } } },
    { new: true }
  ).lean();
  logAuditAsync(req, 'org.candidate_group_create', { targetType: 'company', targetId: req.user.companyId });
  res.status(201).json({ candidateGroups: company.candidateGroups || [] });
});

exports.saveExamTemplate = asyncHandler(async (req, res) => {
  const { name, durationMinutes, questionTypes, adaptiveMode } = req.body || {};
  if (!name || !String(name).trim()) throw new HttpError(400, 'Template name is required');
  const company = await Company.findByIdAndUpdate(
    req.user.companyId,
    {
      $push: {
        examTemplates: {
          name: String(name).trim().slice(0, 100),
          durationMinutes: Math.max(5, Math.min(600, parseInt(durationMinutes || '30', 10) || 30)),
          questionTypes: Array.isArray(questionTypes) && questionTypes.length ? questionTypes : ['mcq', 'coding'],
          adaptiveMode: Boolean(adaptiveMode),
        },
      },
    },
    { new: true }
  ).lean();
  logAuditAsync(req, 'org.template_create', { targetType: 'company', targetId: req.user.companyId });
  res.status(201).json({ examTemplates: company.examTemplates || [] });
});

exports.inviteHrMember = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || String(password).length < 8) {
    throw new HttpError(400, 'Name, valid email, and password (8+ chars) are required');
  }
  const norm = String(email).toLowerCase().trim();
  const exists = await User.findOne({ email: norm }).select('_id').lean();
  if (exists) throw new HttpError(409, 'A user with this email already exists');

  const user = await User.create({
    name: String(name).trim(),
    email: norm,
    passwordHash: await bcrypt.hash(String(password), 10),
    role: 'hr',
    companyId: req.user.companyId,
    emailVerified: true,
  });
  await logAudit(req, 'org.hr_member_added', { targetType: 'user', targetId: user._id });
  res.status(201).json({ member: { id: user._id, name: user.name, email: user.email, role: user.role, status: user.status } });
});
