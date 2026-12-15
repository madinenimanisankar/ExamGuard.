const crypto = require('crypto');
const SecurityEvent = require('../models/SecurityEvent');
const SecurityAlert = require('../models/SecurityAlert');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const AuditLog = require('../models/AuditLog');
const RemoteAccessDetection = require('../models/RemoteAccessDetection');
const { csvEscape, HttpError } = require('../utils/helpers');

const VALID_FORENSIC_OUTCOMES = [
  'confirmed_violation',
  'inconclusive',
  'false_positive',
  'technical_issue',
  'requires_further_investigation',
];

function computeEventHash({ prevHash, sessionId, chainSeq, type, source, serverReceivedAt, meta }) {
  const canonicalMeta = JSON.stringify(meta || {}, Object.keys(meta || {}).sort());
  const payload = `${prevHash}|${sessionId}|${chainSeq}|${type}|${source}|${new Date(serverReceivedAt).toISOString()}|${canonicalMeta}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function verifyForensicChain(events = []) {
  const chained = (events || [])
    .filter((e) => e && e.chainSeq > 0 && e.eventHash)
    .sort((a, b) => a.chainSeq - b.chainSeq);

  if (chained.length === 0) {
    return {
      verified: true,
      totalEvents: (events || []).length,
      chainedEvents: 0,
      brokenAtSeq: null,
      disclaimer:
        'Hash chaining verifies server-side immutability since ingestion; client-originated browser events depend on client integrity.',
    };
  }

  let expectedPrev = 'GENESIS';
  for (const ev of chained) {
    if (ev.prevHash !== expectedPrev && chained[0].chainSeq === ev.chainSeq) {
      // Allow chains starting mid-session for older migrated sessions
      expectedPrev = ev.prevHash;
    } else if (ev.prevHash !== expectedPrev) {
      return {
        verified: false,
        totalEvents: events.length,
        chainedEvents: chained.length,
        brokenAtSeq: ev.chainSeq,
        reason: `prevHash mismatch at seq ${ev.chainSeq}`,
        disclaimer:
          'Hash chaining verifies server-side immutability since ingestion; client-originated browser events depend on client integrity.',
      };
    }
    const recomputed = computeEventHash({
      prevHash: ev.prevHash,
      sessionId: String(ev.sessionId),
      chainSeq: ev.chainSeq,
      type: ev.type,
      source: ev.source,
      serverReceivedAt: ev.serverReceivedAt || ev.occurredAt,
      meta: ev.meta || {},
    });
    if (recomputed !== ev.eventHash) {
      return {
        verified: false,
        totalEvents: events.length,
        chainedEvents: chained.length,
        brokenAtSeq: ev.chainSeq,
        reason: `eventHash digest mismatch at seq ${ev.chainSeq}`,
        disclaimer:
          'Hash chaining verifies server-side immutability since ingestion; client-originated browser events depend on client integrity.',
      };
    }
    expectedPrev = ev.eventHash;
  }

  return {
    verified: true,
    totalEvents: events.length,
    chainedEvents: chained.length,
    brokenAtSeq: null,
    headHash: expectedPrev,
    disclaimer:
      'Hash chaining verifies server-side immutability since ingestion; client-originated browser events depend on client integrity.',
  };
}

async function getSessionForensics(sessionId, companyId) {
  const session = await ExamSession.findById(sessionId)
    .populate('candidateId', 'name email')
    .lean();
  if (!session) throw new HttpError(404, 'Exam session not found');

  const exam = await Exam.findOne({ _id: session.examId, companyId }).select('_id title companyId').lean();
  if (!exam) throw new HttpError(404, 'Exam session not found');

  const [events, alerts, remoteIncidents, auditLogs] = await Promise.all([
    SecurityEvent.find({ sessionId: session._id, type: { $ne: 'heartbeat' } })
      .sort({ chainSeq: 1, occurredAt: 1 })
      .limit(500)
      .lean(),
    SecurityAlert.find({ sessionId: session._id }).sort({ createdAt: -1 }).lean(),
    RemoteAccessDetection.find({ sessionId: session._id }).sort({ createdAt: -1 }).lean(),
    AuditLog.find({ targetId: String(session._id) }).sort({ at: -1 }).limit(100).lean(),
  ]);

  const integrity = verifyForensicChain(events);
  return {
    session: {
      id: session._id,
      examId: exam._id,
      examTitle: exam.title,
      candidate: session.candidateId,
      status: session.status,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      submittedAt: session.submittedAt,
      riskScore: session.riskScore || 0,
      remoteAssistanceRisk: session.remoteAssistanceRisk || 0,
      lastEventHash: session.lastEventHash || 'GENESIS',
    },
    integrity,
    events,
    alerts,
    remoteIncidents,
    auditLogs,
  };
}

function formatForensicCsv(data) {
  const header = ['ChainSeq', 'ServerReceivedAt', 'OccurredAt', 'Type', 'Source', 'DetectionMethod', 'Detail', 'EventHash', 'PrevHash'].join(',');
  const lines = (data.events || []).map((e) =>
    [
      e.chainSeq || 0,
      e.serverReceivedAt ? new Date(e.serverReceivedAt).toISOString() : '',
      e.occurredAt ? new Date(e.occurredAt).toISOString() : '',
      csvEscape(e.type),
      csvEscape(e.source),
      csvEscape(e.detectionMethod || e.source),
      csvEscape(e.meta?.detail || e.meta?.processName || ''),
      csvEscape(e.eventHash || ''),
      csvEscape(e.prevHash || ''),
    ].join(',')
  );
  return [header, ...lines].join('\n');
}

module.exports = {
  VALID_FORENSIC_OUTCOMES,
  computeEventHash,
  verifyForensicChain,
  getSessionForensics,
  formatForensicCsv,
};
