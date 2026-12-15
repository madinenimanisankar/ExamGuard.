const Exam = require('../models/Exam');
const Question = require('../models/Question');
const ExamSession = require('../models/ExamSession');
const Invitation = require('../models/Invitation');
const Registration = require('../models/Registration');
const SecurityAlert = require('../models/SecurityAlert');
const Company = require('../models/Company');
const { QUESTION_TYPES } = require('../models/Exam');
const cache = require('../utils/cache');
const { HttpError, asyncHandler, logAudit, logAuditAsync } = require('../utils/helpers');
const { requireHr, scopedExam } = require('../middleware/auth');

const VISIBILITY_MODES = ['manual', 'immediate', 'after_end'];

function validateExamPayload(body) {
  const { title, jobRole, description, instructions, startAt, endAt, durationMinutes, questionTypes, negativeMarking, sections, resultVisibility } = body || {};
  if (!title || !String(title).trim()) throw new HttpError(400, 'Examination title is required');
  if (!jobRole || !String(jobRole).trim()) throw new HttpError(400, 'Job role / assessment purpose is required');
  const start = new Date(startAt);
  const end = new Date(endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new HttpError(400, 'Valid start and end date-times are required');
  if (end <= start) throw new HttpError(400, 'End time must be after start time');
  const duration = Number(durationMinutes);
  if (!Number.isInteger(duration) || duration < 5 || duration > 600) throw new HttpError(400, 'Duration must be between 5 and 600 minutes');
  if (!Array.isArray(questionTypes) || questionTypes.length === 0) {
    throw new HttpError(400, 'Select at least one question type (MCQ, Coding, Descriptive, Aptitude)');
  }
  const types = [...new Set(questionTypes)];
  if (types.some((t) => !QUESTION_TYPES.includes(t))) throw new HttpError(400, 'Unknown question type selected');

  const negEnabled = Boolean(negativeMarking?.enabled);
  const negVal = negEnabled ? Number(negativeMarking?.defaultNegative ?? 0) : 0;
  if (!Number.isFinite(negVal) || negVal < 0 || negVal > 100) {
    throw new HttpError(400, 'Negative marking penalty must be between 0 and 100');
  }

  let cleanSections = [];
  if (sections != null) {
    if (!Array.isArray(sections) || sections.length > 20) {
      throw new HttpError(400, 'Sections must be an array of at most 20 items');
    }
    cleanSections = sections
      .filter((s) => s && String(s.name || '').trim())
      .map((s) => {
        const tl = s.timeLimitMinutes == null || s.timeLimitMinutes === '' ? 0 : Number(s.timeLimitMinutes);
        if (!Number.isFinite(tl) || tl < 0 || tl > 600) {
          throw new HttpError(400, 'Section time limit must be between 0 and 600 minutes');
        }
        return { name: String(s.name).trim().slice(0, 80), timeLimitMinutes: Math.round(tl) };
      });
  }

  const vis = resultVisibility == null ? 'manual' : String(resultVisibility);
  if (!VISIBILITY_MODES.includes(vis)) {
    throw new HttpError(400, 'Result visibility must be manual, immediate, or after_end');
  }

  return {
    title: String(title).trim(),
    jobRole: String(jobRole).trim(),
    description: String(description || ''),
    instructions: String(instructions || ''),
    startAt: start,
    endAt: end,
    durationMinutes: duration,
    questionTypes: types,
    negativeMarking: { enabled: negEnabled, defaultNegative: Math.round(negVal * 100) / 100 },
    sections: cleanSections,
    resultVisibility: vis,
    adaptiveMode: Boolean(body?.adaptiveMode),
    skillCriteria: Array.isArray(body?.skillCriteria)
      ? body.skillCriteria.map((s) => String(s || '').trim().slice(0, 60)).filter(Boolean).slice(0, 20)
      : [],
  };
}

async function assertEditable(exam) {
  if (exam.status === 'closed') throw new HttpError(409, 'This examination is closed and can no longer be edited');
  if (exam.status === 'published') {
    const started = await ExamSession.countDocuments({ examId: exam._id });
    if (started > 0) throw new HttpError(409, 'Candidates have started this examination; editing is locked');
  }
}

async function recomputeTotalMarks(examId) {
  const agg = await Question.aggregate([{ $match: { examId } }, { $group: { _id: null, total: { $sum: '$marks' } } }]);
  const total = agg[0]?.total || 0;
  await Exam.updateOne({ _id: examId }, { $set: { totalMarks: total } });
  return total;
}

exports.create = asyncHandler(async (req, res) => {
  const data = validateExamPayload(req.body);
  const exam = await Exam.create({ ...data, companyId: req.companyId, createdBy: req.user._id });
  cache.del(`exams:company:${req.companyId}`);
  await logAudit(req, 'exam.create', { targetType: 'exam', targetId: exam._id });
  res.status(201).json({ exam });
});

exports.list = asyncHandler(async (req, res) => {
  const listKey = `exams:company:${req.companyId}`;
  const cached = cache.get(listKey);
  if (cached) return res.json(cached);

  const [exams, company] = await Promise.all([
    Exam.find({ companyId: req.companyId }).sort({ createdAt: -1 }).lean(),
    Company.findById(req.companyId).select('status').lean(),
  ]);
  const examIds = exams.map((e) => e._id);
  let qMap = new Map(), invMap = new Map(), sessMap = new Map(), alertMap = new Map();
  if (examIds.length > 0) {
    const [qCounts, invCounts, sessCounts, alertCounts] = await Promise.all([
      Question.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
      Invitation.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
      ExamSession.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
      SecurityAlert.aggregate([{ $match: { examId: { $in: examIds }, status: { $in: ['new', 'under_review'] } } }, { $group: { _id: '$examId', n: { $sum: 1 } } }]),
    ]);
    const toMap = (arr) => new Map(arr.map((x) => [String(x._id), x.n]));
    qMap = toMap(qCounts);
    invMap = toMap(invCounts);
    sessMap = toMap(sessCounts);
    alertMap = toMap(alertCounts);
  }
  const withCounts = exams.map((e) => {
    const id = String(e._id);
    return {
      ...e,
      questionCount: qMap.get(id) || 0,
      invitationCount: invMap.get(id) || 0,
      sessionCount: sessMap.get(id) || 0,
      openAlerts: alertMap.get(id) || 0,
    };
  });
  const payload = { exams: withCounts, companyStatus: company?.status };
  cache.set(listKey, payload, 5000);
  res.json(payload);
});

exports.getOne = asyncHandler(async (req, res) => res.json({ exam: req.exam }));

exports.update = asyncHandler(async (req, res) => {
  await assertEditable(req.exam);
  const data = validateExamPayload(req.body);
  Object.assign(req.exam, data);
  await req.exam.save();
  cache.del(`exam:${req.exam._id}`);
  cache.del(`exam:pub:${req.exam._id}`);
  cache.del(`exams:company:${req.companyId}`);
  await logAudit(req, 'exam.update', { targetType: 'exam', targetId: req.exam._id });
  res.json({ exam: req.exam });
});

exports.publish = asyncHandler(async (req, res) => {
  await assertEditable(req.exam);
  const company = await Company.findById(req.companyId).select('status').lean();
  if (!company || company.status !== 'verified') {
    throw new HttpError(403, 'Your company must be verified by the ExamGuard platform administrator before you can publish examinations');
  }
  const counts = await Question.aggregate([{ $match: { examId: req.exam._id } }, { $group: { _id: '$type', n: { $sum: 1 } } }]);
  const byType = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  for (const t of req.exam.questionTypes) {
    if (!byType[t]) throw new HttpError(400, `Add at least one "${t}" question before publishing`);
  }
  if ((await Question.countDocuments({ examId: req.exam._id })) === 0) throw new HttpError(400, 'Add questions before publishing');
  req.exam.totalMarks = await recomputeTotalMarks(req.exam._id);
  req.exam.status = 'published';
  await req.exam.save();
  cache.del(`exam:${req.exam._id}`);
  cache.del(`exam:pub:${req.exam._id}`);
  cache.del(`exams:company:${req.companyId}`);
  await logAudit(req, 'exam.publish', { targetType: 'exam', targetId: req.exam._id });
  res.json({ exam: req.exam });
});

exports.close = asyncHandler(async (req, res) => {
  req.exam.status = 'closed';
  await req.exam.save();
  cache.del(`exam:${req.exam._id}`);
  cache.del(`exam:pub:${req.exam._id}`);
  cache.del(`exams:company:${req.companyId}`);
  await logAudit(req, 'exam.close', { targetType: 'exam', targetId: req.exam._id });
  res.json({ exam: req.exam });
});

exports.remove = asyncHandler(async (req, res) => {
  if (req.exam.status !== 'draft') throw new HttpError(409, 'Only draft examinations can be deleted');
  await Question.deleteMany({ examId: req.exam._id });
  await Exam.deleteOne({ _id: req.exam._id });
  cache.del(`exams:company:${req.companyId}`);
  await logAudit(req, 'exam.delete', { targetType: 'exam', targetId: req.exam._id });
  res.json({ message: 'Examination deleted' });
});

exports.updateMonitoring = asyncHandler(async (req, res) => {
  if (req.exam.status === 'closed') throw new HttpError(409, 'This examination is closed and can no longer be edited');
  const { monitoring } = req.body || {};
  if (!monitoring || typeof monitoring !== 'object') throw new HttpError(400, 'Monitoring settings are required');
  const existingTh = req.exam.monitoring?.thresholds?.toObject?.() || req.exam.monitoring?.thresholds || { medium: 40, high: 70, critical: 90 };
  const th = monitoring.thresholds || {};
  const medium = th.medium != null ? Number(th.medium) : existingTh.medium;
  const high = th.high != null ? Number(th.high) : existingTh.high;
  const critical = th.critical != null ? Number(th.critical) : existingTh.critical;
  if (![medium, high, critical].every(Number.isFinite)) throw new HttpError(400, 'Thresholds must be valid numbers');
  if (medium < 5 || medium >= high || high >= critical || critical > 100) {
    throw new HttpError(400, 'Thresholds must be in ascending order (5 <= medium < high < critical <= 100)');
  }
  if (monitoring.prohibitedList != null) {
    if (!Array.isArray(monitoring.prohibitedList) || monitoring.prohibitedList.some((s) => typeof s !== 'string' || s.length > 60)) {
      throw new HttpError(400, 'Prohibited list must be an array of short strings');
    }
  }
  req.exam.monitoring = {
    ...req.exam.monitoring.toObject(),
    fullscreenRequired: Boolean(monitoring.fullscreenRequired),
    agentRequired: monitoring.agentRequired == null ? req.exam.monitoring.agentRequired : Boolean(monitoring.agentRequired),
    mediaRequired: monitoring.mediaRequired == null ? (req.exam.monitoring.mediaRequired ?? true) : Boolean(monitoring.mediaRequired),
    managedMode: monitoring.managedMode
      ? {
          enabled: Boolean(monitoring.managedMode.enabled),
          kioskRequired: Boolean(monitoring.managedMode.kioskRequired),
          approvedApps: Array.isArray(monitoring.managedMode.approvedApps)
            ? monitoring.managedMode.approvedApps.map((s) => String(s).trim().slice(0, 60)).filter(Boolean).slice(0, 20)
            : [],
        }
      : req.exam.monitoring.managedMode,
    simulatorEnabled: false,
    weights: { ...req.exam.monitoring.weights.toObject(), ...(monitoring.weights || {}) },
    thresholds: { medium, high, critical },
    prohibitedList: monitoring.prohibitedList ?? req.exam.monitoring.prohibitedList,
  };
  await req.exam.save();
  cache.del(`exam:${req.exam._id}`);
  logAuditAsync(req, 'exam.monitoring.update', { targetType: 'exam', targetId: req.exam._id });
  res.json({ exam: req.exam });
});

exports.stats = asyncHandler(async (req, res) => {
  const examId = req.exam._id;
  const [invitations, registrations, activeSessions, submitted, alertsOpen] = await Promise.all([
    Invitation.countDocuments({ examId }),
    Registration.countDocuments({ examId }),
    ExamSession.countDocuments({ examId, status: 'active' }),
    ExamSession.countDocuments({ examId, status: 'submitted' }),
    SecurityAlert.countDocuments({ examId, status: { $in: ['new', 'under_review'] } }),
  ]);
  res.json({ invitations, registrations, activeSessions, submitted, alertsOpen, questionCount: await Question.countDocuments({ examId }) });
});

exports.recompute = recomputeTotalMarks;
exports.assertEditable = assertEditable;
exports.validateExamPayload = validateExamPayload;
