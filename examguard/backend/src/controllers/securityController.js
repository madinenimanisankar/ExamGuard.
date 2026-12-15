const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const User = require('../models/User');
const SecurityEvent = require('../models/SecurityEvent');
const SecurityAlert = require('../models/SecurityAlert');
const MediaCapture = require('../models/MediaCapture');
const Question = require('../models/Question');
const Submission = require('../models/Submission');
const mediaStorage = require('../services/mediaStorage');
const { finalizeSessionSubmissions } = require('../services/sessionSweeper');
const engine = require('../services/securityEngine');
const securityBus = require('../services/securityBus');
const eventQueue = require('../services/eventQueue');
const cache = require('../utils/cache');
const { HttpError, asyncHandler, logAuditAsync } = require('../utils/helpers');
const { scopedExam } = require('../middleware/auth');

const THROTTLE_MS = 3000;

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const out = {};
  for (const k of ['processName', 'detail', 'url', 'target', 'key']) {
    if (typeof meta[k] === 'string') out[k] = meta[k].slice(0, 120);
  }
  for (const k of ['length', 'durationMs', 'screenCount']) {
    if (Number.isFinite(Number(meta[k]))) out[k] = Number(meta[k]);
  }
  return out;
}

async function loadActiveSessionAndExam(sessionId, candidateId) {
  const sessKey = `sess:${sessionId}`;
  let session = cache.get(sessKey);
  if (!session) {
    session = await ExamSession.findById(sessionId)
      .select('_id examId candidateId status riskScore peakRiskScore alertsCount')
      .lean();
    if (session && session.status === 'active') cache.set(sessKey, session, 10000);
  }
  if (!session || String(session.candidateId) !== String(candidateId)) {
    throw new HttpError(404, 'Exam session not found');
  }
  if (session.status !== 'active') return { session, exam: null, inactive: 'session not active' };

  const examKey = `exam:${session.examId}`;
  let exam = cache.get(examKey);
  if (!exam) {
    exam = await Exam.findById(session.examId).select('_id companyId status monitoring').lean();
    if (exam) cache.set(examKey, exam, 15000);
  }
  if (!exam || exam.status !== 'published') return { session, exam: null, inactive: 'exam not active' };
  return { session, exam, inactive: null };
}

function normalizeOccurredAt(raw) {
  let d = raw ? new Date(raw) : new Date();
  if (Number.isNaN(d.getTime()) || d > new Date(Date.now() + 5000)) d = new Date();
  return d;
}

function isThrottled(sessionId, type) {
  if (type === 'heartbeat') return false;
  const key = `thr:${sessionId}:${type}`;
  if (cache.get(key)) return true;
  cache.set(key, true, THROTTLE_MS);
  return false;
}

// Layer A/B single event ingestion: queued asynchronously for high concurrency.
exports.postEvent = asyncHandler(async (req, res) => {
  const { sessionId, type, meta } = req.body || {};
  if (!engine.EVENT_TYPES[type]) throw new HttpError(400, 'Unknown security event type');
  if (!sessionId) throw new HttpError(400, 'sessionId is required');

  const { session, exam, inactive } = await loadActiveSessionAndExam(sessionId, req.user._id);
  if (inactive) return res.json({ ok: true, ignored: inactive });

  if (isThrottled(session._id, type)) {
    return res.json({ ok: true, throttled: true });
  }

  const occurredAt = normalizeOccurredAt(req.body?.occurredAt);
  try {
    await eventQueue.enqueue({
      exam,
      session,
      items: [{ type, source: 'browser', meta: sanitizeMeta(meta), occurredAt }],
    });
  } catch (err) {
    if (err.code === 'QUEUE_OVERLOAD' || err.code === 'DISTRIBUTED_QUEUE_UNAVAILABLE') {
      res.setHeader('Retry-After', '3');
      throw err;
    }
    throw err;
  }
  res.status(202).json({ ok: true, queued: true });
});

// Layer A/B batched event ingestion: queues up to 25 events in 1 cycle.
exports.postBatch = asyncHandler(async (req, res) => {
  const { sessionId, events } = req.body || {};
  if (!sessionId) throw new HttpError(400, 'sessionId is required');
  if (!Array.isArray(events) || events.length === 0) return res.json({ ok: true, accepted: 0 });

  const { session, exam, inactive } = await loadActiveSessionAndExam(sessionId, req.user._id);
  if (inactive) return res.json({ ok: true, ignored: inactive });

  const accepted = [];
  for (const ev of events.slice(0, 25)) {
    if (!ev || !engine.EVENT_TYPES[ev.type]) continue;
    if (isThrottled(session._id, ev.type)) continue;
    accepted.push({
      type: ev.type,
      source: 'browser',
      meta: sanitizeMeta(ev.meta),
      occurredAt: normalizeOccurredAt(ev.occurredAt),
    });
  }
  if (accepted.length > 0) {
    try {
      await eventQueue.enqueue({ exam, session, items: accepted });
    } catch (err) {
      if (err.code === 'QUEUE_OVERLOAD' || err.code === 'DISTRIBUTED_QUEUE_UNAVAILABLE') {
        res.setHeader('Retry-After', '3');
        throw err;
      }
      throw err;
    }
  }
  res.status(202).json({ ok: true, accepted: accepted.length, queued: accepted.length > 0 });
});

// Device simulation endpoint retired; monitoring relies on genuine browser, media, and agent signals.

exports.alerts = asyncHandler(async (req, res) => {
  const filter = { companyId: req.user.companyId };
  if (req.query.examId) filter.examId = req.query.examId;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.riskLevel) filter.riskLevel = req.query.riskLevel;
  if (req.query.source) filter['evidence.source'] = req.query.source;
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchedUsers = await User.find({ $or: [{ email: rx }, { name: rx }] }).select('_id').limit(100).lean();
      filter.candidateId = { $in: matchedUsers.map((u) => u._id) };
    }
  }
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const skip = (page - 1) * limit;

  const [alerts, total] = await Promise.all([
    SecurityAlert.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('candidateId', 'name email').populate('examId', 'title').lean(),
    SecurityAlert.countDocuments(filter),
  ]);
  res.json({ alerts, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.bulkReview = asyncHandler(async (req, res) => {
  const { alertIds, status } = req.body || {};
  if (!Array.isArray(alertIds) || !alertIds.length) throw new HttpError(400, 'alertIds array required');
  if (!['under_review', 'resolved', 'inconclusive'].includes(status)) throw new HttpError(400, 'Invalid review status');

  const alerts = await SecurityAlert.find({ _id: { $in: alertIds.slice(0, 100) }, companyId: req.user.companyId });
  if (!alerts.length) throw new HttpError(404, 'No matching alerts found');

  for (const alert of alerts) {
    alert.status = status;
    alert.review.reviewedBy = req.user._id;
    alert.review.reviewedAt = new Date();
    if (status === 'under_review') alert.review.decision = 'Bulk review started';
    await alert.save();
    securityBus.publish(req.user.companyId, { type: 'alert_reviewed', examId: String(alert.examId), alertId: String(alert._id), status });
  }
  logAuditAsync(req, 'alert.bulk_review', { targetType: 'alert', targetId: alertIds[0], meta: { status, count: alerts.length } });
  res.json({ updated: alerts.length });
});

exports.exportAlerts = asyncHandler(async (req, res) => {
  const filter = { companyId: req.user.companyId };
  if (req.query.examId) filter.examId = req.query.examId;
  if (req.query.status) filter.status = req.query.status;
  if (req.query.riskLevel) filter.riskLevel = req.query.riskLevel;
  if (req.query.source) filter['evidence.source'] = req.query.source;
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchedUsers = await User.find({ $or: [{ email: rx }, { name: rx }] }).select('_id').limit(100).lean();
      filter.candidateId = { $in: matchedUsers.map((u) => u._id) };
    }
  }

  const alerts = await SecurityAlert.find(filter)
    .sort({ createdAt: -1 })
    .limit(5000)
    .populate('candidateId', 'name email')
    .populate('examId', 'title')
    .lean();

  const headers = ['Alert ID', 'Exam', 'Candidate', 'Email', 'Risk Level', 'Risk Score', 'Category', 'Status', 'Source', 'Reasons', 'Created At'];
  const rows = alerts.map((a) => {
    const source = a.evidence?.some((e) => e.source === 'agent') ? 'agent' : a.evidence?.some((e) => e.source === 'simulation') ? 'simulation' : 'browser';
    return [
      a._id,
      a.examId?.title || '',
      a.candidateId?.name || '',
      a.candidateId?.email || '',
      a.riskLevel,
      a.riskScore,
      a.category || 'mixed',
      a.status,
      source,
      (a.reasons || []).join('; '),
      new Date(a.createdAt).toISOString(),
    ];
  });

  const csv = [headers.join(','), ...rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="alerts-export-${Date.now()}.csv"`);
  res.send(csv);
});

exports.alertDetail = asyncHandler(async (req, res) => {
  const alert = await SecurityAlert.findOne({ _id: req.params.id, companyId: req.user.companyId }).populate('candidateId', 'name email').populate('examId', 'title').lean();
  if (!alert) throw new HttpError(404, 'Alert not found');
  res.json({ alert });
});

exports.review = asyncHandler(async (req, res) => {
  const alert = await SecurityAlert.findOne({ _id: req.params.id, companyId: req.user.companyId });
  if (!alert) throw new HttpError(404, 'Alert not found');
  const { status, decision, note } = req.body || {};
  if (!['new', 'under_review', 'resolved', 'inconclusive'].includes(status)) throw new HttpError(400, 'Invalid review status');
  alert.status = status;
  if (decision != null) alert.review.decision = String(decision).slice(0, 500);
  if (note) alert.review.notes.push({ text: String(note).slice(0, 2000), by: req.user.email, at: new Date() });
  alert.review.reviewedBy = req.user._id;
  alert.review.reviewedAt = new Date();
  await alert.save();
  securityBus.publish(req.user.companyId, { type: 'alert_reviewed', examId: String(alert.examId), alertId: String(alert._id), status });
  logAuditAsync(req, 'alert.review', { targetType: 'alert', targetId: alert._id, meta: { status } });
  res.json({ alert });
});

exports.sessions = asyncHandler(async (req, res) => {
  const examFilter = { companyId: req.user.companyId };
  if (req.query.examId) examFilter._id = req.query.examId;
  const exams = await Exam.find(examFilter).select('_id title').lean();
  const examMap = new Map(exams.map((e) => [String(e._id), e.title]));
  if (exams.length === 0) {
    return res.json({ sessions: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 1 } });
  }

  const sessFilter = { examId: { $in: exams.map((e) => e._id) } };
  if (req.query.status) sessFilter.status = req.query.status;
  if (req.query.search) {
    const q = String(req.query.search).trim().slice(0, 80);
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchedUsers = await User.find({ $or: [{ email: rx }, { name: rx }] }).select('_id').limit(100).lean();
      sessFilter.candidateId = { $in: matchedUsers.map((u) => u._id) };
    }
  }

  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const skip = (page - 1) * limit;

  const [sessions, total] = await Promise.all([
    ExamSession.find(sessFilter).sort({ startedAt: -1 }).skip(skip).limit(limit).populate('candidateId', 'name email').lean(),
    ExamSession.countDocuments(sessFilter),
  ]);
  res.json({
    sessions: sessions.map((s) => ({
      id: s._id,
      _id: s._id,
      examId: s.examId,
      examTitle: examMap.get(String(s.examId)) || '—',
      candidate: s.candidateId,
      status: s.status,
      startedAt: s.startedAt,
      endsAt: s.endsAt,
      submittedAt: s.submittedAt,
      lastActivityAt: s.lastActivityAt,
      agentStatus: s.agentStatus || 'not_connected',
      agentLastSeenAt: s.agentLastSeenAt || null,
      riskScore: s.riskScore,
      peakRiskScore: s.peakRiskScore || s.riskScore || 0,
      alertsCount: s.alertsCount,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

exports.sessionEvents = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId).select('_id examId').lean();
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId: req.user.companyId }).select('_id').lean();
  if (!exam) throw new HttpError(404, 'Session not found');
  const events = await SecurityEvent.find({ sessionId: session._id, type: { $ne: 'heartbeat' } })
    .sort({ occurredAt: -1 })
    .limit(100)
    .select('_id type source occurredAt meta')
    .lean();
  res.json({ events });
});

exports.sessionMedia = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId).select('_id examId').lean();
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId: req.user.companyId }).select('_id').lean();
  if (!exam) throw new HttpError(404, 'Session not found');
  const media = await MediaCapture.find({ sessionId: session._id })
    .sort({ capturedAt: -1 })
    .limit(40)
    .select('_id kind mimeType trigger storageProvider dataUrl objectKey objectUrl capturedAt')
    .lean();
  res.json({
    media: media.map((m) => {
      const signedSrc = m.storageProvider === 's3'
        ? (mediaStorage.createPresignedGetUrl({ keyOrUrl: m.objectKey || m.objectUrl, expiresSec: 900 }) || m.objectUrl)
        : m.dataUrl;
      return { ...m, src: signedSrc };
    }),
  });
});

exports.warnSession = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId).select('_id examId status').lean();
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId: req.user.companyId }).select('_id companyId title').lean();
  if (!exam) throw new HttpError(404, 'Session not found');
  if (session.status !== 'active') throw new HttpError(409, 'Only active exam sessions can receive live warnings');

  const message = String(req.body?.message || '').trim().slice(0, 300);
  if (message.length < 3) throw new HttpError(400, 'Warning message must be at least 3 characters');

  const issuedAt = new Date().toISOString();
  securityBus.publishSession(session._id, {
    type: 'proctor_warning',
    message,
    issuedBy: req.user.name || req.user.email,
    issuedAt,
  });
  logAuditAsync(req, 'security.session_warn', { targetType: 'session', targetId: session._id, meta: { examId: exam._id, message } });
  res.json({ ok: true, issuedAt, message });
});

exports.terminateSession = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId);
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId: req.user.companyId }).lean();
  if (!exam) throw new HttpError(404, 'Session not found');
  if (session.status !== 'active') throw new HttpError(409, 'Session is already closed');

  const reason = String(req.body?.reason || 'Session terminated by exam proctor').trim().slice(0, 300);
  const [questions, subs] = await Promise.all([
    Question.find({ examId: session.examId }).sort({ order: 1 }).lean(),
    Submission.find({ sessionId: session._id }),
  ]);
  const { autoScore, pendingReview } = await finalizeSessionSubmissions(session, questions, subs, exam);
  session.status = 'submitted';
  session.submittedAt = new Date();
  session.terminatedByProctor = true;
  session.terminationReason = reason;
  await session.save();
  cache.del(`sess:${session._id}`);

  securityBus.publishSession(session._id, {
    type: 'session_terminated',
    reason,
    terminatedAt: session.submittedAt.toISOString(),
  });
  securityBus.publish(exam.companyId, {
    type: 'session_update',
    examId: String(exam._id),
    sessionId: String(session._id),
    status: 'submitted',
    riskScore: session.riskScore,
    peakRiskScore: session.peakRiskScore,
    alertsCount: session.alertsCount,
    lastActivityAt: session.submittedAt.toISOString(),
  });
  logAuditAsync(req, 'security.session_terminate', { targetType: 'session', targetId: session._id, meta: { examId: exam._id, reason, autoScore, pendingReview } });
  res.json({ ok: true, status: session.status, reason });
});

exports.extendSession = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId);
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId: req.user.companyId }).select('_id companyId title').lean();
  if (!exam) throw new HttpError(404, 'Session not found');

  const extraMinutes = Math.min(120, Math.max(1, parseInt(req.body?.extraMinutes, 10) || 10));
  const reopen = Boolean(req.body?.reopen);
  const reason = String(req.body?.reason || 'Extra time granted by exam proctor').trim().slice(0, 300);

  if (session.status !== 'active' && !reopen) {
    throw new HttpError(409, 'Session is already closed; pass reopen=true to resume it with extra time');
  }

  const nowMs = Date.now();
  const baseMs = Math.max(nowMs, new Date(session.endsAt).getTime());
  session.endsAt = new Date(baseMs + extraMinutes * 60000);
  if (session.status !== 'active' && reopen) {
    session.status = 'active';
    session.submittedAt = null;
    session.terminatedByProctor = false;
    session.terminationReason = '';
  }
  await session.save();
  cache.del(`sess:${session._id}`);

  securityBus.publishSession(session._id, {
    type: 'session_extended',
    endsAt: session.endsAt.toISOString(),
    extraMinutes,
    reopened: reopen,
    reason,
  });
  securityBus.publish(exam.companyId, {
    type: 'session_update',
    examId: String(exam._id),
    sessionId: String(session._id),
    status: session.status,
    endsAt: session.endsAt.toISOString(),
    riskScore: session.riskScore,
    peakRiskScore: session.peakRiskScore,
    alertsCount: session.alertsCount,
  });
  logAuditAsync(req, 'security.session_extend', { targetType: 'session', targetId: session._id, meta: { examId: exam._id, extraMinutes, reopen, reason } });
  res.json({ ok: true, status: session.status, endsAt: session.endsAt, extraMinutes, reopened: reopen });
});

// Real-time Server-Sent Events (SSE) stream for HR monitors and alerts consoles.
exports.stream = (req, res) => {
  const examIdFilter = req.query.examId ? String(req.query.examId) : null;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

  const unsub = securityBus.subscribe(req.user.companyId, (payload) => {
    if (examIdFilter && payload.examId && payload.examId !== examIdFilter) return;
    res.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(`event: heartbeat\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsub();
  });
};

exports.routesRef = { scopedExam };
