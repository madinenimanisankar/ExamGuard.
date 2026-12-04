const Submission = require('../models/Submission');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const Registration = require('../models/Registration');
const SecurityAlert = require('../models/SecurityAlert');
const { HttpError, asyncHandler, csvEscape, logAudit } = require('../utils/helpers');

// Computes per-exam score rows using MongoDB aggregation for scores so large
// exams (10,000+ submissions) never load all Submission documents into Node RAM.
async function buildPaginatedResultRows(exam, { page = 1, limit = 50, search = '' } = {}) {
  const [sessions, scoreAgg, openAlertsAgg, registeredCandidates, categoryAgg, questionDocs, qPerfAgg] = await Promise.all([
    ExamSession.find({ examId: exam._id })
      .populate('candidateId', 'name email')
      .select('_id candidateId status startedAt submittedAt riskScore peakRiskScore alertsCount')
      .lean(),
    Submission.aggregate([
      { $match: { examId: exam._id } },
      {
        $group: {
          _id: '$sessionId',
          totalScore: { $sum: { $ifNull: ['$score', 0] } },
          pendingManual: { $sum: { $cond: [{ $eq: ['$status', 'pending_review'] }, 1, 0] } },
        },
      },
    ]),
    SecurityAlert.aggregate([
      { $match: { examId: exam._id } },
      {
        $group: {
          _id: '$sessionId',
          any: { $sum: 1 },
          open: { $sum: { $cond: [{ $in: ['$status', ['new', 'under_review']] }, 1, 0] } },
        },
      },
    ]),
    Registration.countDocuments({ examId: exam._id }),
    SecurityAlert.aggregate([
      { $match: { examId: exam._id } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Question.find({ examId: exam._id }).sort({ order: 1 }).select('_id text type marks order').lean(),
    Submission.aggregate([
      { $match: { examId: exam._id } },
      {
        $group: {
          _id: '$questionId',
          attempts: { $sum: 1 },
          avgScore: { $avg: { $ifNull: ['$score', 0] } },
        },
      },
    ]),
  ]);

  const aggMap = new Map(scoreAgg.map((r) => [String(r._id), r]));
  const alertMap = new Map(openAlertsAgg.map((a) => [String(a._id), a]));

  const ranked = sessions.map((s) => {
    const agg = aggMap.get(String(s._id)) || { totalScore: 0, pendingManual: 0 };
    const al = alertMap.get(String(s._id)) || { open: 0, any: 0 };
    return {
      sessionId: s._id,
      candidateId: s.candidateId?._id,
      name: s.candidateId?.name || 'Deleted user',
      email: s.candidateId?.email || '—',
      status: s.status,
      startedAt: s.startedAt,
      submittedAt: s.submittedAt,
      timeTakenMin: s.submittedAt ? Math.max(0, Math.round((new Date(s.submittedAt) - new Date(s.startedAt)) / 60000)) : null,
      totalScore: Math.round((agg.totalScore || 0) * 100) / 100,
      maxScore: exam.totalMarks,
      pendingManual: agg.pendingManual || 0,
      openAlerts: al.open || 0,
      totalAlerts: al.any || 0,
      securityStatus: (al.open || 0) > 0 ? 'review_pending' : 'clear',
      riskScore: s.riskScore || 0,
      peakRiskScore: s.peakRiskScore || s.riskScore || 0,
    };
  });

  ranked.sort((a, b) => b.totalScore - a.totalScore);
  let rank = 0;
  let lastScore = null;
  ranked.forEach((r, i) => {
    if (r.totalScore !== lastScore) {
      rank = i + 1;
      lastScore = r.totalScore;
    }
    r.rank = r.status === 'submitted' ? rank : null;
  });

  const th = { medium: 40, high: 70, critical: 90, ...(exam.monitoring?.thresholds || {}) };
  const riskDistribution = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const r of ranked) {
    const s = r.peakRiskScore ?? r.riskScore ?? 0;
    if (s >= th.critical) riskDistribution.critical += 1;
    else if (s >= th.high) riskDistribution.high += 1;
    else if (s >= th.medium) riskDistribution.medium += 1;
    else riskDistribution.low += 1;
  }

  const submittedRows = ranked.filter((r) => r.status === 'submitted');
  const passCut = exam.totalMarks > 0 ? exam.totalMarks * 0.4 : 0;
  const passCount = submittedRows.filter((r) => r.totalScore >= passCut).length;
  const failCount = Math.max(0, submittedRows.length - passCount);
  const scores = ranked.map((r) => r.totalScore);
  const qPerfMap = new Map(qPerfAgg.map((q) => [String(q._id), q]));
  const questionAnalytics = questionDocs.map((q, idx) => {
    const st = qPerfMap.get(String(q._id)) || { attempts: 0, avgScore: 0 };
    return {
      questionId: q._id,
      index: idx + 1,
      text: q.text,
      type: q.type,
      marks: q.marks,
      attempts: st.attempts,
      avgScore: Math.round((st.avgScore || 0) * 100) / 100,
    };
  });

  const summary = {
    registeredCandidates,
    totalSessions: ranked.length,
    completed: submittedRows.length,
    pendingCandidates: Math.max(0, registeredCandidates - submittedRows.length),
    pendingManual: ranked.reduce((a, r) => a + r.pendingManual, 0),
    flaggedSessions: ranked.filter((r) => r.openAlerts > 0).length,
    avgScore: ranked.length ? Math.round((ranked.reduce((a, r) => a + r.totalScore, 0) / ranked.length) * 100) / 100 : 0,
    highestScore: scores.length ? Math.max(...scores) : 0,
    lowestScore: scores.length ? Math.min(...scores) : 0,
    passCount,
    failCount,
    passRate: submittedRows.length ? Math.round((passCount / submittedRows.length) * 100) : 0,
    riskDistribution,
    incidentDistribution: categoryAgg.map((c) => ({ category: c._id || 'mixed', count: c.count })),
    questionAnalytics,
  };

  const q = String(search || '').trim().toLowerCase();
  const filtered = q
    ? ranked.filter((r) => r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q))
    : ranked;

  const total = filtered.length;
  const sliced = limit > 0 ? filtered.slice((page - 1) * limit, page * limit) : filtered;
  const pageSessionIds = sliced.map((r) => r.sessionId);

  // Fetch per-question-type breakdown ONLY for the current page of sessions
  const typeAgg = pageSessionIds.length
    ? await Submission.aggregate([
        { $match: { examId: exam._id, sessionId: { $in: pageSessionIds } } },
        {
          $lookup: {
            from: Question.collection.name,
            localField: 'questionId',
            foreignField: '_id',
            as: 'q',
          },
        },
        { $unwind: { path: '$q', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: { sessionId: '$sessionId', type: { $ifNull: ['$q.type', 'unknown'] } },
            score: { $sum: { $ifNull: ['$score', 0] } },
          },
        },
      ])
    : [];

  const breakdownBySession = new Map();
  for (const t of typeAgg) {
    const sid = String(t._id.sessionId);
    if (!breakdownBySession.has(sid)) breakdownBySession.set(sid, {});
    breakdownBySession.get(sid)[t._id.type] = Math.round(t.score * 100) / 100;
  }

  const rows = sliced.map((r) => ({
    ...r,
    breakdown: breakdownBySession.get(String(r.sessionId)) || {},
  }));

  return {
    rows,
    summary,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / (limit || 1))) },
  };
}

async function buildResultRows(exam) {
  const { rows } = await buildPaginatedResultRows(exam, { page: 1, limit: 0 });
  return rows;
}

exports.buildPaginatedResultRows = buildPaginatedResultRows;
exports.buildResultRows = buildResultRows;

exports.forExam = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const hasPagingParams = Boolean(req.query.page || req.query.limit || req.query.search);
  const limit = hasPagingParams ? Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10) || 50)) : 0;
  const result = await buildPaginatedResultRows(req.exam, {
    page,
    limit,
    search: req.query.search || '',
  });
  res.json({
    exam: req.exam,
    rows: result.rows,
    summary: result.summary,
    pagination: result.pagination,
  });
});

exports.csv = asyncHandler(async (req, res) => {
  const rows = await buildResultRows(req.exam);
  const header = ['Candidate', 'Email', 'Status', 'Total Score', 'Max Score', 'MCQ', 'Coding', 'Descriptive', 'Aptitude', 'Rank', 'Security Review', 'Risk Score', 'Peak Risk Score', 'Total Alerts', 'Pending Manual Review', 'Submitted At'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.name, r.email, r.status, r.totalScore, r.maxScore,
      r.breakdown.mcq || 0, r.breakdown.coding || 0, r.breakdown.descriptive || 0, r.breakdown.aptitude || 0,
      r.rank ?? '', r.securityStatus, r.riskScore ?? 0, r.peakRiskScore ?? 0, r.totalAlerts ?? 0, r.pendingManual, r.submittedAt || '',
    ].map(csvEscape).join(','));
  }
  await logAudit(req, 'results.export_csv', { targetType: 'exam', targetId: req.exam._id });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="examguard-results-${req.exam._id}.csv"`);
  res.send(lines.join('\n'));
});

exports.scoreSubmission = asyncHandler(async (req, res) => {
  const sub = await Submission.findById(req.params.submissionId);
  if (!sub) throw new HttpError(404, 'Submission not found');
  const exam = await Exam.findById(sub.examId);
  if (!exam || String(exam.companyId) !== String(req.user.companyId)) throw new HttpError(404, 'Submission not found');
  const q = await Question.findById(sub.questionId);
  if (!q || q.type !== 'descriptive') throw new HttpError(400, 'Only descriptive answers can be scored manually');
  const score = Number(req.body?.score);
  if (!Number.isFinite(score) || score < 0 || score > q.marks) throw new HttpError(400, `Score must be between 0 and ${q.marks}`);
  sub.score = score;
  sub.status = 'evaluated';
  sub.autoFeedback = String(req.body?.feedback || 'Manually reviewed').slice(0, 500);
  sub.evaluatedAt = new Date();
  await sub.save();
  await logAudit(req, 'results.manual_score', { targetType: 'submission', targetId: sub._id, meta: { score } });
  res.json({ submission: sub });
});

exports.release = asyncHandler(async (req, res) => {
  req.exam.resultsReleased = true;
  await req.exam.save();
  await logAudit(req, 'results.release', { targetType: 'exam', targetId: req.exam._id });
  res.json({ exam: req.exam });
});

// Full attempt detail for authorized HR reviewers (manual scoring, evidence).
exports.forSession = asyncHandler(async (req, res) => {
  const session = await ExamSession.findById(req.params.sessionId).populate('candidateId', 'name email');
  if (!session) throw new HttpError(404, 'Session not found');
  const exam = await Exam.findById(session.examId);
  if (!exam || String(exam.companyId) !== String(req.user.companyId)) throw new HttpError(404, 'Session not found');
  const subs = await Submission.find({ sessionId: session._id }).populate('questionId').sort({ createdAt: 1 }).lean();
  res.json({
    session,
    candidate: session.candidateId,
    submissions: subs
      .filter((s) => s.questionId)
      .map((s) => ({
        id: s._id,
        question: {
          id: s.questionId._id,
          text: s.questionId.text,
          type: s.questionId.type,
          marks: s.questionId.marks,
          options: s.questionId.options,
          modelAnswer: s.questionId.modelAnswer,
        },
        score: s.score,
        status: s.status,
        feedback: s.autoFeedback,
        answer: s.answer,
      })),
  });
});
