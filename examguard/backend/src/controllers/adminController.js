const mongoose = require('mongoose');
const os = require('os');
const Company = require('../models/Company');
const User = require('../models/User');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const ExamSession = require('../models/ExamSession');
const SecurityAlert = require('../models/SecurityAlert');
const AuditLog = require('../models/AuditLog');
const mailer = require('../services/mailer');
const eventQueue = require('../services/eventQueue');
const securityBus = require('../services/securityBus');
const redis = require('../services/redisClient');
const cache = require('../utils/cache');
const { getRecentErrors } = require('../middleware/error');
const { buildPaginatedResultRows } = require('./resultController');
const { HttpError, asyncHandler, logAudit, logAuditAsync } = require('../utils/helpers');

const SAFE_USER_SELECT = '-passwordHash -verificationTokenHash -resetTokenHash';

exports.overview = asyncHandler(async (req, res) => {
  const cached = cache.get('admin:overview');
  if (cached) return res.json(cached);

  const [companyAgg, users, examAgg, sessionAgg, alertAgg] = await Promise.all([
    Company.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    User.countDocuments({}),
    Exam.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ExamSession.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    SecurityAlert.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);

  const toMap = (rows) => {
    let total = 0;
    const m = {};
    for (const r of rows || []) {
      m[r._id] = r.n;
      total += r.n;
    }
    return { total, m };
  };

  const comp = toMap(companyAgg);
  const ex = toMap(examAgg);
  const sess = toMap(sessionAgg);
  const al = toMap(alertAgg);

  const payload = {
    companies: comp.total,
    pendingCompanies: comp.m.pending || 0,
    suspendedCompanies: comp.m.suspended || 0,
    users,
    exams: ex.total,
    publishedExams: ex.m.published || 0,
    sessions: sess.total,
    activeSessions: sess.m.active || 0,
    alerts: al.total,
    openAlerts: (al.m.new || 0) + (al.m.under_review || 0),
  };
  cache.set('admin:overview', payload, 8000);
  res.json(payload);
});

exports.companies = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) filter.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const [companies, total] = await Promise.all([
    Company.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('ownerUserId', 'name email emailVerified status').lean(),
    Company.countDocuments(filter),
  ]);
  res.json({ companies, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.companyDetail = asyncHandler(async (req, res) => {
  const company = await Company.findById(req.params.id).populate('ownerUserId', 'name email emailVerified status createdAt').lean();
  if (!company) throw new HttpError(404, 'Company not found');
  const [hrUsers, exams, openAlerts] = await Promise.all([
    User.find({ companyId: company._id }).select(SAFE_USER_SELECT).sort({ createdAt: -1 }).lean(),
    Exam.find({ companyId: company._id }).sort({ createdAt: -1 }).lean(),
    SecurityAlert.countDocuments({ companyId: company._id, status: { $in: ['new', 'under_review'] } }),
  ]);
  const examIds = exams.map((e) => e._id);
  const totalSessions = examIds.length ? await ExamSession.countDocuments({ examId: { $in: examIds } }) : 0;
  res.json({
    company,
    hrUsers,
    exams,
    stats: { hrCount: hrUsers.length, examCount: exams.length, totalSessions, openAlerts },
  });
});

exports.verifyCompany = asyncHandler(async (req, res) => {
  const { status } = req.body || {};
  if (!['verified', 'rejected', 'pending', 'suspended'].includes(status)) throw new HttpError(400, 'Invalid company status');
  const company = await Company.findById(req.params.id);
  if (!company) throw new HttpError(404, 'Company not found');
  company.status = status;
  company.verifiedAt = status === 'verified' ? new Date() : company.verifiedAt;
  company.verifiedBy = req.user._id;
  await company.save();
  cache.del(`company:${company._id}`);
  cache.del(`exams:company:${company._id}`);
  cache.del('admin:overview');
  const owner = await User.findById(company.ownerUserId);
  if (status === 'verified' && owner) await mailer.sendCompanyVerifiedEmail(company, owner);
  await logAudit(req, 'admin.company.status', { targetType: 'company', targetId: company._id, meta: { status } });
  res.json({ company });
});

exports.users = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.role) filter.role = String(req.query.role);
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: rx }, { email: rx }];
    }
  }
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select(SAFE_USER_SELECT).populate('companyId', 'name status').lean(),
    User.countDocuments(filter),
  ]);
  res.json({ users, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.userDetail = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select(SAFE_USER_SELECT).populate('companyId', 'name status').lean();
  if (!user) throw new HttpError(404, 'User not found');
  const [sessionCount, alertCount] = await Promise.all([
    ExamSession.countDocuments({ candidateId: user._id }),
    SecurityAlert.countDocuments({ candidateId: user._id }),
  ]);
  res.json({ user, stats: { sessionCount, alertCount } });
});

exports.updateUserStatus = asyncHandler(async (req, res) => {
  const { status, reason } = req.body || {};
  if (!['active', 'suspended', 'disabled'].includes(status)) throw new HttpError(400, 'Invalid account status');
  if (String(req.params.id) === String(req.user._id)) {
    throw new HttpError(400, 'Administrators cannot suspend or disable their own account');
  }
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  user.status = status;
  user.suspendedAt = status === 'active' ? null : new Date();
  user.statusReason = String(reason || '').trim().slice(0, 300);
  if (status !== 'active') {
    user.tokenVersion = (user.tokenVersion || 0) + 1;
  }
  await user.save();
  cache.del(`user:${user._id}`);
  await logAudit(req, 'admin.user.status', { targetType: 'user', targetId: user._id, meta: { status, reason: user.statusReason } });
  const safe = await User.findById(user._id).select(SAFE_USER_SELECT).populate('companyId', 'name status').lean();
  res.json({ user: safe });
});

exports.updateUserRole = asyncHandler(async (req, res) => {
  const { role } = req.body || {};
  if (!['candidate', 'hr', 'admin'].includes(role)) throw new HttpError(400, 'Invalid role');
  if (String(req.params.id) === String(req.user._id)) {
    throw new HttpError(400, 'Administrators cannot alter their own role');
  }
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  if (role === 'hr' && !user.companyId) {
    throw new HttpError(400, 'Cannot assign HR role without a linked company');
  }
  const prevRole = user.role;
  user.role = role;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();
  cache.del(`user:${user._id}`);
  await logAudit(req, 'admin.user.role', { targetType: 'user', targetId: user._id, meta: { from: prevRole, to: role } });
  const safe = await User.findById(user._id).select(SAFE_USER_SELECT).populate('companyId', 'name status').lean();
  res.json({ user: safe });
});

exports.revokeUserSessions = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found');
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();
  cache.del(`user:${user._id}`);
  await logAudit(req, 'admin.user.revoke_sessions', { targetType: 'user', targetId: user._id });
  res.json({ ok: true, message: 'All active sessions for this user have been revoked' });
});

exports.exams = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.companyId) filter.companyId = req.query.companyId;
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: rx }, { jobRole: rx }];
    }
  }
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));

  const [exams, total] = await Promise.all([
    Exam.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('companyId', 'name status').lean(),
    Exam.countDocuments(filter),
  ]);

  const examIds = exams.map((e) => e._id);
  let qMap = new Map(), sessMap = new Map(), alertMap = new Map();
  if (examIds.length > 0) {
    const [qCounts, sessCounts, alertCounts] = await Promise.all([
      Question.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
      ExamSession.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
      SecurityAlert.aggregate([{ $match: { examId: { $in: examIds }, status: { $in: ['new', 'under_review'] } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
    ]);
    const toMap = (arr) => new Map(arr.map((x) => [String(x._id), x.n]));
    qMap = toMap(qCounts);
    sessMap = toMap(sessCounts);
    alertMap = toMap(alertCounts);
  }

  res.json({
    exams: exams.map((e) => ({
      ...e,
      questionCount: qMap.get(String(e._id)) || 0,
      sessionCount: sessMap.get(String(e._id)) || 0,
      openAlerts: alertMap.get(String(e._id)) || 0,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

exports.examReport = asyncHandler(async (req, res) => {
  const exam = await Exam.findById(req.params.examId).populate('companyId', 'name status').lean();
  if (!exam) throw new HttpError(404, 'Examination not found');
  await logAudit(req, 'admin.exam.report_view', { targetType: 'exam', targetId: exam._id });
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10) || 25));
  const result = await buildPaginatedResultRows(exam, { page, limit, search: req.query.search || '' });
  res.json({
    exam,
    rows: result.rows,
    summary: result.summary,
    pagination: result.pagination,
  });
});

exports.auditLogs = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.action) filter.action = { $regex: String(req.query.action).slice(0, 60), $options: 'i' };
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const [logs, total] = await Promise.all([
    AuditLog.find(filter).sort({ at: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  res.json({ logs, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

// Platform admin sees alerts at a high level for abuse investigation.
// This access is itself audit-logged.
exports.alertsOverview = asyncHandler(async (req, res) => {
  logAuditAsync(req, 'admin.alerts_view', {});
  const filter = {};
  if (req.query.status) filter.status = String(req.query.status);
  if (req.query.riskLevel) filter.riskLevel = String(req.query.riskLevel);
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const [alerts, total] = await Promise.all([
    SecurityAlert.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('examId', 'title')
      .populate('candidateId', 'name email')
      .populate('companyId', 'name')
      .lean(),
    SecurityAlert.countDocuments(filter),
  ]);
  res.json({ alerts, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.systemHealth = asyncHandler(async (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const redisReady = redis.isEnabled() ? await redis.ping().catch(() => false) : null;
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const activeSessions = dbReady ? await ExamSession.countDocuments({ status: 'active' }).catch(() => 0) : 0;
  res.json({
    ok: dbReady && (redisReady === null || redisReady === true),
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    cpuCores: os.cpus().length,
    cpuUsage: { userMs: Math.round(cpu.user / 1000), systemMs: Math.round(cpu.system / 1000) },
    db: dbReady ? 'connected' : 'disconnected',
    redis: redisReady === null ? 'disabled' : redisReady ? 'connected' : 'disconnected',
    queue: eventQueue.stats(),
    sseSubscribers: securityBus.subscriberCount(),
    activeSessions,
    memoryMB: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
    recentErrors: getRecentErrors(),
  });
});
