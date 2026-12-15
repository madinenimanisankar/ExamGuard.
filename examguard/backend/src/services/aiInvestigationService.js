const AIInvestigation = require('../models/AIInvestigation');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const SecurityEvent = require('../models/SecurityEvent');
const SecurityAlert = require('../models/SecurityAlert');
const RemoteAccessDetection = require('../models/RemoteAccessDetection');
const Submission = require('../models/Submission');
const { correlateSessionIncidents } = require('./incidentCorrelationService');
const { buildEvidenceSummary } = require('./evidenceSummaryService');
const { explainSessionRisk } = require('./riskExplanationService');
const { HttpError } = require('../utils/helpers');

function deterministicSynthesis({ redactedPayload, clusters, contradictions, riskInfo }) {
  const hasRemote = (redactedPayload.remoteDetections || []).length > 0;
  const confirmedRemote = (redactedPayload.remoteDetections || []).some((d) => d.confirmedSession);
  const eventCount = Object.values(redactedPayload.eventCounts || {}).reduce((a, b) => a + b, 0);

  let incidentTitle = 'Routine Examination Activity';
  let assessment =
    'No significant multi-signal anomalies were detected. Observed behavior appears consistent with normal exam participation.';

  if (confirmedRemote) {
    incidentTitle = 'Possible Unauthorised Remote Assistance (Corroborated)';
    assessment =
      'Multiple independent OS and session signals suggest active remote assistance during the examination. AI findings are advisory; further human investigation and evidence review are recommended before taking action.';
  } else if (hasRemote || riskInfo.riskBreakdown.effectiveMaxRisk >= 60) {
    incidentTitle = 'Elevated Multi-Signal Integrity Alert';
    assessment =
      'Correlated remote-access indicators or elevated browser/media anomalies occurred within overlapping time windows. Review raw forensic timeline and captures to distinguish policy violations from technical glitches.';
  } else if (clusters.length > 0 || eventCount >= 3) {
    incidentTitle = 'Moderate Clustered Activity Detected';
    assessment =
      'Several browser or webcam events clustered briefly. Single clusters do not prove cheating; check context and candidate explanations.';
  } else if (eventCount > 0) {
    incidentTitle = 'Minor Isolated Monitoring Signal';
    assessment =
      'Only isolated low-weight telemetry occurred without corroborating evidence. Likely benign environmental or browser interference.';
  }

  if (contradictions.length > 0 && !confirmedRemote) {
    assessment += ` Context note: ${contradictions[0]}`;
  }

  return {
    providerUsed: 'deterministic_copilot',
    incidentTitle,
    summary: `${incidentTitle} — Browser risk ${riskInfo.riskBreakdown.browserRiskScore}/100, RemoteGuard risk ${riskInfo.riskBreakdown.remoteAssistanceRisk}/100 (${clusters.length} correlated cluster(s)).`,
    aiAssessment: assessment,
  };
}

async function tryExternalAICopilot({ redactedPayload, baseSynthesis }) {
  const apiKey = process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '';
  const apiUrl = process.env.AI_PROVIDER_URL || 'https://api.openai.com/v1/chat/completions';
  const model = process.env.AI_MODEL || 'gpt-4o-mini';
  if (!apiKey) return null;

  try {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(apiUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are ExamGuard Investigation Copilot. Summarize ONLY the provided redacted telemetry. Return JSON with keys incidentTitle, summary, aiAssessment. Never declare a candidate guilty; always state human review is required.',
          },
          { role: 'user', content: JSON.stringify(redactedPayload) },
        ],
      }),
    });
    clearTimeout(tid);
    if (!resp.ok) return null;
    const json = await resp.json();
    const content = json?.choices?.[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content);
    if (!parsed?.aiAssessment || !parsed?.summary) return null;
    return {
      providerUsed: `external:${model}`,
      incidentTitle: String(parsed.incidentTitle || baseSynthesis.incidentTitle).slice(0, 180),
      summary: String(parsed.summary).slice(0, 1000),
      aiAssessment: String(parsed.aiAssessment).slice(0, 1500),
    };
  } catch {
    return null;
  }
}

async function investigateSession({ sessionId, companyId }) {
  const session = await ExamSession.findById(sessionId).populate('candidateId', 'name email').lean();
  if (!session) throw new HttpError(404, 'Exam session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId }).lean();
  if (!exam) throw new HttpError(404, 'Exam session not found');

  const [events, alerts, remoteDetections, submissions] = await Promise.all([
    SecurityEvent.find({ sessionId: session._id, type: { $ne: 'heartbeat' } }).sort({ occurredAt: 1 }).limit(300).lean(),
    SecurityAlert.find({ sessionId: session._id }).sort({ createdAt: -1 }).lean(),
    RemoteAccessDetection.find({ sessionId: session._id }).sort({ createdAt: -1 }).lean(),
    Submission.find({ sessionId: session._id }).select('questionId status score maxScore').lean(),
  ]);

  const { clusters, contradictions, sortedEvents } = correlateSessionIncidents({ events, remoteDetections, alerts });
  const { observedFacts, redactedPayload } = buildEvidenceSummary({
    session,
    exam,
    sortedEvents,
    remoteDetections,
    submissions,
  });
  const riskInfo = explainSessionRisk({ session, sortedEvents, remoteDetections, clusters, contradictions });
  const fallback = deterministicSynthesis({ redactedPayload, clusters, contradictions, riskInfo });
  const external = await tryExternalAICopilot({ redactedPayload, baseSynthesis: fallback });
  const chosen = external || fallback;

  const doc = await AIInvestigation.findOneAndUpdate(
    { sessionId: session._id },
    {
      $set: {
        examId: exam._id,
        companyId: exam.companyId,
        sessionId: session._id,
        candidateId: session.candidateId?._id || session.candidateId,
        providerUsed: chosen.providerUsed,
        incidentTitle: chosen.incidentTitle,
        summary: chosen.summary,
        aiAssessment: chosen.aiAssessment,
        observedFacts,
        correlatedSignals: clusters,
        contradictions,
        riskBreakdown: riskInfo.riskBreakdown,
        confidence: riskInfo.confidence,
        confidenceExplanation: riskInfo.confidenceExplanation,
        recommendedActions: riskInfo.recommendedActions,
      },
    },
    { upsert: true, new: true }
  );

  return doc;
}

module.exports = { investigateSession, deterministicSynthesis };
