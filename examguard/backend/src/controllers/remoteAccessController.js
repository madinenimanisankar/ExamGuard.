const RemoteAccessDetection = require('../models/RemoteAccessDetection');
const AgentHeartbeat = require('../models/AgentHeartbeat');
const RiskAssessment = require('../models/RiskAssessment');
const ExamSession = require('../models/ExamSession');
const securityBus = require('../services/securityBus');
const { HttpError, asyncHandler, escapeRegex, logAudit } = require('../utils/helpers');

const VALID_REVIEW_STATUSES = ['under_review', 'escalated', 'resolved', 'false_positive'];

function scopeFilterForUser(req) {
  if (req.user.role === 'admin') return {};
  return { companyId: req.user.companyId };
}

function csvSafeCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

exports.summary = asyncHandler(async (req, res) => {
  const baseFilter = scopeFilterForUser(req);
  const sessionScope = req.user.role === 'admin' ? {} : undefined;

  let totalMonitoredCandidates = 0;
  let healthyAgents = 0;
  let monitoringInterruptions = 0;

  if (sessionScope) {
    const [monitored, healthy, interruptedAgg] = await Promise.all([
      ExamSession.countDocuments({ agentStatus: { $in: ['active', 'stale'] } }),
      ExamSession.countDocuments({ status: 'active', agentStatus: 'active' }),
      ExamSession.aggregate([
        { $group: { _id: null, total: { $sum: '$monitoringInterruptedCount' } } },
      ]),
    ]);
    totalMonitoredCandidates = monitored;
    healthyAgents = healthy;
    monitoringInterruptions = interruptedAgg[0]?.total || 0;
  } else {
    const Exam = require('../models/Exam');
    const examIds = await Exam.find({ companyId: req.user.companyId }).distinct('_id');
    const [monitored, healthy, interruptedAgg] = await Promise.all([
      ExamSession.countDocuments({ examId: { $in: examIds }, agentStatus: { $in: ['active', 'stale'] } }),
      ExamSession.countDocuments({ examId: { $in: examIds }, status: 'active', agentStatus: 'active' }),
      ExamSession.aggregate([
        { $match: { examId: { $in: examIds } } },
        { $group: { _id: null, total: { $sum: '$monitoringInterruptedCount' } } },
      ]),
    ]);
    totalMonitoredCandidates = monitored;
    healthyAgents = healthy;
    monitoringInterruptions = interruptedAgg[0]?.total || 0;
  }

  const [
    detectedRemoteApplications,
    confirmedRemoteSessions,
    highRiskIncidents,
    criticalIncidents,
    pendingHrInvestigations,
  ] = await Promise.all([
    RemoteAccessDetection.countDocuments(baseFilter),
    RemoteAccessDetection.countDocuments({ ...baseFilter, confirmedSession: true }),
    RemoteAccessDetection.countDocuments({ ...baseFilter, riskLevel: 'high' }),
    RemoteAccessDetection.countDocuments({ ...baseFilter, riskLevel: 'critical' }),
    RemoteAccessDetection.countDocuments({ ...baseFilter, 'review.status': { $in: ['new', 'under_review', 'escalated'] } }),
  ]);

  res.json({
    totalMonitoredCandidates,
    healthyAgents,
    monitoringInterruptions,
    detectedRemoteApplications,
    confirmedRemoteSessions,
    highRiskIncidents,
    criticalIncidents,
    pendingHrInvestigations,
  });
});

exports.list = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '25', 10)));
  const filter = { ...scopeFilterForUser(req) };

  if (req.query.examId) filter.examId = req.query.examId;
  if (req.query.riskLevel) filter.riskLevel = req.query.riskLevel;
  if (req.query.reviewStatus) filter['review.status'] = req.query.reviewStatus;
  if (req.query.category) filter.category = req.query.category;
  if (req.query.confirmedOnly === 'true') filter.confirmedSession = true;
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search).trim().slice(0, 60)), 'i');
    filter.$or = [{ application: rx }, { processName: rx }, { explanation: rx }];
  }

  const [incidents, total] = await Promise.all([
    RemoteAccessDetection.find(filter)
      .sort({ riskScore: -1, lastSeenAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('candidateId', 'name email')
      .populate('examId', 'title jobRole')
      .populate('companyId', 'name')
      .populate('sessionId', 'agentStatus agentHostInfo agentLastSeenAt status monitoringInterruptedCount')
      .lean(),
    RemoteAccessDetection.countDocuments(filter),
  ]);

  res.json({
    incidents,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

exports.detail = asyncHandler(async (req, res) => {
  const filter = { _id: req.params.incidentId, ...scopeFilterForUser(req) };
  const incident = await RemoteAccessDetection.findOne(filter)
    .populate('candidateId', 'name email')
    .populate('examId', 'title jobRole')
    .populate('companyId', 'name')
    .populate('sessionId', 'agentStatus agentHostInfo agentLastSeenAt status monitoringInterruptedCount remoteAssistanceRisk remoteAssistanceLevel')
    .lean();
  if (!incident) throw new HttpError(404, 'Remote-access incident not found');

  const [assessments, heartbeats] = await Promise.all([
    RiskAssessment.find({ sessionId: incident.sessionId?._id || incident.sessionId })
      .sort({ assessedAt: -1 })
      .limit(15)
      .lean(),
    AgentHeartbeat.find({ sessionId: incident.sessionId?._id || incident.sessionId })
      .sort({ observedAt: -1 })
      .limit(25)
      .lean(),
  ]);

  res.json({ incident, assessments, heartbeats });
});

exports.review = asyncHandler(async (req, res) => {
  const { status, note } = req.body || {};
  if (!VALID_REVIEW_STATUSES.includes(status)) {
    throw new HttpError(400, `Invalid review status; expected one of ${VALID_REVIEW_STATUSES.join(', ')}`);
  }

  const filter = { _id: req.params.incidentId, ...scopeFilterForUser(req) };
  const incident = await RemoteAccessDetection.findOne(filter);
  if (!incident) throw new HttpError(404, 'Remote-access incident not found');

  const now = new Date();
  const cleanNote = String(note || '').trim().slice(0, 500);
  incident.review = incident.review || { history: [] };
  incident.review.status = status;
  incident.review.decision = status;
  incident.review.reviewedBy = req.user._id;
  incident.review.reviewedAt = now;
  incident.review.history = incident.review.history || [];
  incident.review.history.push({
    status,
    note: cleanNote,
    by: req.user._id,
    byEmail: req.user.email,
    at: now,
  });

  await incident.save();
  await logAudit(req, 'remote_access.review', {
    targetType: 'remote_access_detection',
    targetId: String(incident._id),
    meta: { status, note: cleanNote },
  });

  securityBus.publish(incident.companyId, {
    type: 'remote_access_reviewed',
    incidentId: String(incident._id),
    status,
    reviewedBy: req.user.email,
    at: now,
  });

  res.json({ incident });
});

exports.exportCsv = asyncHandler(async (req, res) => {
  const filter = { ...scopeFilterForUser(req) };
  if (req.query.riskLevel) filter.riskLevel = req.query.riskLevel;
  if (req.query.reviewStatus) filter['review.status'] = req.query.reviewStatus;
  if (req.query.confirmedOnly === 'true') filter.confirmedSession = true;

  const rows = await RemoteAccessDetection.find(filter)
    .sort({ riskScore: -1, lastSeenAt: -1 })
    .limit(2000)
    .populate('candidateId', 'name email')
    .populate('examId', 'title')
    .populate('companyId', 'name')
    .lean();

  const header = [
    'IncidentID',
    'Company',
    'Exam',
    'CandidateEmail',
    'Application',
    'ProcessName',
    'SessionStage',
    'ConfirmedSession',
    'RiskScore',
    'RiskLevel',
    'Confidence',
    'DetectionMethods',
    'ReviewStatus',
    'LastSeenAt',
    'Explanation',
  ].join(',');

  const lines = rows.map((r) =>
    [
      r._id,
      r.companyId?.name || '',
      r.examId?.title || '',
      r.candidateId?.email || '',
      r.application,
      r.processName,
      r.sessionStage,
      r.confirmedSession ? 'yes' : 'no',
      r.riskScore,
      r.riskLevel,
      r.confidence,
      (r.detectionMethods || []).join('|'),
      r.review?.status || 'new',
      r.lastSeenAt ? new Date(r.lastSeenAt).toISOString() : '',
      r.explanation,
    ]
      .map(csvSafeCell)
      .join(',')
  );

  await logAudit(req, 'remote_access.export', { meta: { count: rows.length } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="examguard-remote-access-incidents.csv"');
  res.send([header, ...lines].join('\n'));
});
