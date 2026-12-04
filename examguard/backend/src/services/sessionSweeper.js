// Background worker that automatically finalizes abandoned active ExamSessions
// past endsAt + SUBMIT_GRACE_SECONDS. Uses Redis distributed locking when available
// plus atomic MongoDB status transitions so multiple instances never double-process.
const crypto = require('crypto');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const Submission = require('../models/Submission');
const AuditLog = require('../models/AuditLog');
const evaluator = require('./evaluator');
const redis = require('./redisClient');
const cache = require('../utils/cache');

const SUBMIT_GRACE_SECONDS = 60;
const SWEEP_INTERVAL_MS = parseInt(process.env.SWEEP_INTERVAL_MS || '30000', 10);
const LOCK_KEY = 'lock:examguard:session_sweeper';
const INSTANCE_ID = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

let timer = null;
let running = false;

async function finalizeSessionSubmissions(session, questions, existingSubs, exam = null) {
  const subByQ = new Map(existingSubs.map((s) => [String(s.questionId), s]));
  let autoScore = 0;
  let pendingReview = 0;
  const evalOps = [];

  for (const q of questions) {
    const sub = subByQ.get(String(q._id));
    const answer = sub?.answer || { selected: null, code: '', language: 'javascript', text: '' };
    const result = await evaluator.evaluateSubmission(q, answer, exam);
    const evaluatedAt = new Date();
    evalOps.push(
      Submission.findOneAndUpdate(
        { sessionId: session._id, questionId: q._id },
        {
          $setOnInsert: { answer, maxScore: q.marks, candidateId: session.candidateId, examId: session.examId },
          $set: { status: result.status, score: result.score, maxScore: q.marks, autoFeedback: result.feedback, evaluatedAt },
        },
        { upsert: true }
      )
    );
    if (result.status === 'evaluated') autoScore += result.score;
    else pendingReview += 1;
  }
  await Promise.all(evalOps);
  return { autoScore: Math.round(autoScore * 100) / 100, pendingReview };
}

async function sweepOnce() {
  if (running) return { swept: 0 };
  running = true;
  let swept = 0;
  try {
    if (redis.isReady()) {
      const acquired = await redis.setNxPx(LOCK_KEY, INSTANCE_ID, Math.max(5000, SWEEP_INTERVAL_MS - 2000)).catch(() => false);
      if (!acquired) return { swept: 0, skipped: 'lock_held' };
    }

    const cutoff = new Date(Date.now() - SUBMIT_GRACE_SECONDS * 1000);
    const expiredCandidates = await ExamSession.find({ status: 'active', endsAt: { $lte: cutoff } })
      .select('_id')
      .limit(100)
      .lean();

    for (const cand of expiredCandidates) {
      // Atomic claim prevents duplicate processing across concurrent workers/instances
      const claimed = await ExamSession.findOneAndUpdate(
        { _id: cand._id, status: 'active' },
        { $set: { status: 'expired' } },
        { new: true }
      );
      if (!claimed) continue;

      const [exam, questions, subs] = await Promise.all([
        Exam.findById(claimed.examId).select('negativeMarking').lean(),
        Question.find({ examId: claimed.examId }).sort({ order: 1 }).lean(),
        Submission.find({ sessionId: claimed._id }).lean(),
      ]);
      const summary = await finalizeSessionSubmissions(claimed, questions, subs, exam);
      if (!claimed.submittedAt) {
        await ExamSession.updateOne({ _id: claimed._id }, { $set: { submittedAt: claimed.endsAt } });
      }
      cache.del(`sess:${claimed._id}`);
      AuditLog.create({
        actorId: claimed.candidateId,
        actorEmail: 'system-sweeper',
        actorRole: 'system',
        action: 'attempt.auto_expired',
        targetType: 'session',
        targetId: String(claimed._id),
        meta: summary,
        at: new Date(),
      }).catch(() => {});
      swept += 1;
    }
    return { swept };
  } catch (e) {
    console.error('[sweeper] error:', e.message);
    return { swept, error: e.message };
  } finally {
    running = false;
  }
}

function startSweeper() {
  if (timer) return;
  timer = setInterval(() => {
    sweepOnce();
  }, SWEEP_INTERVAL_MS);
  timer.unref?.();
}

function stopSweeper() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  SUBMIT_GRACE_SECONDS,
  finalizeSessionSubmissions,
  sweepOnce,
  startSweeper,
  stopSweeper,
};
