// Background worker that automatically finalizes abandoned active ExamSessions
// past endsAt + SUBMIT_GRACE_SECONDS. Uses Redis distributed locking when available
// plus atomic MongoDB status transitions so multiple instances never double-process.
const crypto = require('crypto');
const mongoose = require('mongoose');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const Submission = require('../models/Submission');
const AuditLog = require('../models/AuditLog');
const AgentHeartbeat = require('../models/AgentHeartbeat');
const evaluator = require('./evaluator');
const eventQueue = require('./eventQueue');
const securityBus = require('./securityBus');
const remoteRisk = require('./remoteAssistanceRiskEngine');
const aiInvestigationService = require('./aiInvestigationService');
const redis = require('./redisClient');
const cache = require('../utils/cache');

const SUBMIT_GRACE_SECONDS = 60;
const AGENT_TIMEOUT_MS = parseInt(process.env.AGENT_HEARTBEAT_TIMEOUT_MS || '30000', 10);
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
          $setOnInsert: { answer, candidateId: session.candidateId, examId: session.examId },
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

async function checkAgentHeartbeatTimeouts(now = new Date()) {
  const staleCutoff = new Date(now.getTime() - AGENT_TIMEOUT_MS);
  const staleCandidates = await ExamSession.find({
    status: 'active',
    agentStatus: 'active',
    agentLastSeenAt: { $lte: staleCutoff },
  })
    .select('_id examId candidateId monitoringInterruptedCount remoteAssistanceRisk')
    .limit(100)
    .lean();

  let interrupted = 0;
  for (const s of staleCandidates) {
    const claimed = await ExamSession.findOneAndUpdate(
      { _id: s._id, status: 'active', agentStatus: 'active' },
      {
        $set: { agentStatus: 'stale', lastMonitoringInterruptionAt: now },
        $inc: { monitoringInterruptedCount: 1 },
      },
      { new: true }
    );
    if (!claimed) continue;
    cache.del(`sess:${claimed._id}`);

    const exam = await Exam.findById(claimed.examId).select('_id companyId monitoring').lean();
    if (!exam) continue;

    await AgentHeartbeat.create({
      sessionId: claimed._id,
      examId: exam._id,
      companyId: exam.companyId,
      candidateId: claimed.candidateId,
      status: 'monitoring_interrupted',
      detail: `No heartbeat received within ${Math.round(AGENT_TIMEOUT_MS / 1000)}s`,
      observedAt: now,
    }).catch(() => {});

    await eventQueue
      .enqueue({
        exam,
        session: claimed,
        items: [
          {
            type: 'monitoring_interrupted',
            source: 'agent',
            occurredAt: now,
            meta: {
              processName: 'examguard-agent',
              check: 'heartbeat_timeout',
              detail: 'MONITORING_INTERRUPTED: Desktop Companion Agent stopped heartbeating during active exam',
            },
          },
        ],
      })
      .catch(() => {});

    await remoteRisk
      .ingestAgentFindings({
        exam,
        session: claimed,
        findings: [],
        lifecycleEvents: [{ type: 'monitoring_interrupted', detail: 'Agent heartbeat timed out' }],
        observedAt: now,
      })
      .catch(() => {});

    securityBus.publish(exam.companyId, {
      type: 'session_update',
      examId: String(exam._id),
      sessionId: String(claimed._id),
      agentStatus: 'stale',
      monitoringInterrupted: true,
      at: now,
    });
    interrupted += 1;
  }
  return interrupted;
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
        Exam.findById(claimed.examId).select('companyId negativeMarking').lean(),
        Question.find({ examId: claimed.examId }).sort({ order: 1 }).lean(),
        Submission.find({ sessionId: claimed._id }).lean(),
      ]);
      const summary = await finalizeSessionSubmissions(claimed, questions, subs, exam);
      if (!claimed.submittedAt) {
        await ExamSession.updateOne({ _id: claimed._id }, { $set: { submittedAt: claimed.endsAt } });
      }
      cache.del(`sess:${claimed._id}`);
      if (exam?.companyId) {
        await aiInvestigationService.investigateSession({ sessionId: claimed._id, companyId: exam.companyId }).catch(() => {});
      }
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
    if (mongoose.connection.readyState === 1) {
      await checkAgentHeartbeatTimeouts(new Date());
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
  AGENT_TIMEOUT_MS,
  checkAgentHeartbeatTimeouts,
  finalizeSessionSubmissions,
  sweepOnce,
  startSweeper,
  stopSweeper,
};
