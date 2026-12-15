// Remote Assistance Risk Engine (Phases 6 & 7).
// Produces an explainable `remoteAssistanceRisk` score (0-100) using independent,
// non-double-counted evidence signals across process, service, network, confirmed session,
// monitoring interruptions, and time-windowed exam behavior anomalies.
const RemoteAccessDetection = require('../models/RemoteAccessDetection');
const RiskAssessment = require('../models/RiskAssessment');
const ExamSession = require('../models/ExamSession');
const SecurityEvent = require('../models/SecurityEvent');
const securityBus = require('./securityBus');

const DEFAULT_REMOTE_THRESHOLDS = {
  moderate: 20,
  elevated: 40,
  high: 60,
  critical: 80,
};

const SIGNAL_WEIGHTS = {
  remote_site_access: 10,
  process_running: 15,
  renamed_masquerade: 25,
  service_running: 10,
  network_listening: 12,
  network_established: 15,
  virtual_display: 15,
  window_visible: 15,
  confirmed_remote_session: 35,
  multiple_remote_indicators: 10,
  corroborating_exam_anomaly: 10,
};

const CORROBORATING_EVENT_TYPES = [
  'tab_hidden',
  'fullscreen_exit',
  'multiple_faces',
  'face_missing',
  'camera_lost',
  'camera_obscured',
];

function classifyRemoteRiskLevel(score, customThresholds = null) {
  const th = { ...DEFAULT_REMOTE_THRESHOLDS, ...(customThresholds || {}) };
  if (score >= th.critical) return 'critical';
  if (score >= th.high) return 'high';
  if (score >= th.elevated) return 'elevated';
  if (score >= th.moderate) return 'moderate';
  return 'low';
}

function computeRemoteAssistanceScore({
  findings = [],
  sessionAssessments = [],
  monitoringInterruptions = 0,
  corroboratingEvents = [],
  thresholds = null,
}) {
  const activeSignals = {};
  const contributingEvidence = [];
  let rawScore = 0;

  // Installed-only assessments (without active process/service/network/session) do NOT add risk.
  const activeFindings = (findings || []).filter((f) => f && f.sessionStage !== 'installed');

  const hasProcess = activeFindings.some((f) =>
    ['os_process', 'prohibited_list', 'pe_metadata_masquerade', 'masqueraded_system_name'].includes(f.check)
  );
  const hasRemoteSite = activeFindings.some((f) => f.check === 'browser_extension_domain');
  const hasMasquerade = activeFindings.some((f) =>
    ['pe_metadata_masquerade', 'masqueraded_system_name'].includes(f.check)
  );
  const hasService = activeFindings.some((f) => f.check === 'windows_service');
  const hasVirtualDisplay = activeFindings.some((f) => f.check === 'virtual_display');
  const hasWindowVisible = activeFindings.some((f) => f.check === 'window_title');
  const hasEstablishedNetwork = activeFindings.some(
    (f) => f.check === 'network_port' && /ESTABLISHED/i.test(String(f.state || f.detail || ''))
  );
  const hasListeningNetwork =
    !hasEstablishedNetwork && activeFindings.some((f) => f.check === 'network_port');
  const hasConfirmedSession =
    (sessionAssessments || []).some((a) => a.confirmed || a.sessionStage === 'session_confirmed') ||
    activeFindings.some((f) => f.confirmedSession || ['win32_session', 'qwinsta_session'].includes(f.check));

  const distinctApps = new Set(
    activeFindings
      .map((f) => String(f.appId || f.application || f.processName || '').toLowerCase())
      .filter(Boolean)
  );

  const addSignal = (key, label) => {
    if (activeSignals[key]) return;
    const w = SIGNAL_WEIGHTS[key] || 0;
    activeSignals[key] = w;
    rawScore += w;
    contributingEvidence.push(`${label} (+${w})`);
  };

  if (hasRemoteSite) addSignal('remote_site_access', 'Remote desktop web domain accessed during examination');
  if (hasProcess) addSignal('process_running', 'Remote assistance process running');
  if (hasMasquerade) addSignal('renamed_masquerade', 'Renamed or system-masqueraded binary indicator');
  if (hasService) addSignal('service_running', 'Remote assistance background service active');
  if (hasEstablishedNetwork) addSignal('network_established', 'Established remote-control network connection');
  else if (hasListeningNetwork) addSignal('network_listening', 'Remote-control listening socket active');
  if (hasVirtualDisplay) addSignal('virtual_display', 'Virtual display / mirror capture driver active');
  if (hasWindowVisible) addSignal('window_visible', 'Remote assistance UI window open');
  if (hasConfirmedSession) addSignal('confirmed_remote_session', 'Authoritative remote-control session confirmed');
  if (distinctApps.size >= 2) {
    addSignal('multiple_remote_indicators', `${distinctApps.size} distinct remote-access applications detected`);
  }
  const monitoringIntegrityIssue = monitoringInterruptions > 0;
  if (monitoringIntegrityIssue) {
    // Monitoring interruptions raise an integrity record rather than inflating cheating risk points.
    contributingEvidence.push(`Monitoring integrity notice: ${monitoringInterruptions} agent interruption(s) recorded (+0 cheating points)`);
  }

  // Face absence or tab switch ALONE never generates remote-assistance risk.
  // It adds a bounded corroboration bonus only when independent remote-access signals exist.
  const hasAnyRemoteSignal = rawScore > 0;
  if (hasAnyRemoteSignal && Array.isArray(corroboratingEvents) && corroboratingEvents.length > 0) {
    const types = [...new Set(corroboratingEvents.map((e) => e.type))].slice(0, 4).join(', ');
    addSignal('corroborating_exam_anomaly', `Correlated exam anomalies within window (${types})`);
  }

  const newScore = Math.min(100, Math.round(rawScore));
  const level = classifyRemoteRiskLevel(newScore, thresholds);

  let confidence = 0.25;
  if (hasConfirmedSession) confidence = 0.97;
  else if (hasMasquerade || (hasProcess && (hasEstablishedNetwork || hasVirtualDisplay))) confidence = 0.9;
  else if (hasProcess || hasWindowVisible || hasEstablishedNetwork || hasRemoteSite) confidence = 0.78;
  else if (monitoringIntegrityIssue) confidence = 0.5;

  const explanation =
    contributingEvidence.length > 0
      ? `Remote assistance risk classified as ${level.toUpperCase()} (${newScore}/100): ${contributingEvidence.join('; ')}. Human review required before any academic decision.`
      : 'No active remote-assistance risk indicators detected.';

  return {
    score: newScore,
    level,
    confidence: Number(confidence.toFixed(2)),
    monitoringIntegrityIssue,
    signalWeights: activeSignals,
    contributingEvidence,
    explanation,
  };
}

async function ingestAgentFindings({
  exam,
  session,
  findings = [],
  sessionAssessments = [],
  lifecycleEvents = [],
  seq = 0,
  observedAt = new Date(),
}) {
  const windowAgo = new Date(Date.now() - 5 * 60 * 1000);
  const corroborating = await SecurityEvent.find({
    sessionId: session._id,
    type: { $in: CORROBORATING_EVENT_TYPES },
    occurredAt: { $gte: windowAgo },
  })
    .select('type occurredAt')
    .limit(15)
    .lean();

  const interruptions = (session.monitoringInterruptedCount || 0) +
    lifecycleEvents.filter((l) => l.type === 'monitoring_interrupted').length;

  const previousScore = session.remoteAssistanceRisk || 0;
  const computed = computeRemoteAssistanceScore({
    findings,
    sessionAssessments,
    monitoringInterruptions: interruptions,
    corroboratingEvents: corroborating,
    thresholds: exam.monitoring?.remoteAssistanceThresholds,
  });

  const newScore = Math.max(previousScore, computed.score);
  const newLevel = classifyRemoteRiskLevel(newScore, exam.monitoring?.remoteAssistanceThresholds);

  await ExamSession.updateOne(
    { _id: session._id },
    {
      $set: {
        remoteAssistanceRisk: newScore,
        remoteAssistanceLevel: newLevel,
      },
    }
  );

  await RiskAssessment.create({
    sessionId: session._id,
    examId: exam._id,
    companyId: exam.companyId,
    candidateId: session.candidateId,
    previousScore,
    newScore,
    level: newLevel,
    confidence: computed.confidence,
    contributingEvidence: computed.contributingEvidence,
    signalWeights: computed.signalWeights,
    explanation: computed.explanation,
    assessedAt: observedAt,
  });

  // Group active findings by appId to upsert incident cards
  const assessMap = new Map((sessionAssessments || []).map((a) => [a.appId, a]));
  const byApp = new Map();
  for (const f of findings) {
    const appId = String(f.appId || f.processName || 'remote_tool').slice(0, 120);
    if (!byApp.has(appId)) byApp.set(appId, []);
    byApp.get(appId).push(f);
  }

  const upsertedIncidents = [];
  for (const [appId, items] of byApp.entries()) {
    const primary = items[0];
    const assess = assessMap.get(appId);
    const methods = [...new Set(items.map((i) => i.check).filter(Boolean))];
    const netConns = items
      .filter((i) => i.check === 'network_port')
      .map((i) => ({
        protocol: i.protocol || 'TCP',
        localAddress: i.localAddress || '',
        remoteAddress: i.remoteAddress || '',
        port: i.port ? Number(i.port) : undefined,
        state: i.state || '',
        observedAt: i.observedAt ? new Date(i.observedAt) : observedAt,
      }));
    const procItem = items.find((i) => i.pid || i.executablePath || i.originalFilename) || primary;
    const confirmed = Boolean(assess?.confirmed || items.some((i) => i.confirmedSession));
    const sessionStage = assess?.sessionStage || primary.sessionStage || (confirmed ? 'session_confirmed' : 'running');

    const newEvidenceEntries = items.slice(0, 8).map((i) => ({
      kind: i.type || 'remote_desktop',
      check: i.check || 'os_process',
      detail: String(i.detail || '').slice(0, 350),
      at: observedAt,
      source: 'agent',
      seq: Number(seq) || 0,
      meta: {
        processName: i.processName,
        pid: i.pid,
        originalFilename: i.originalFilename,
        productName: i.productName,
        executablePath: i.executablePath,
        port: i.port,
      },
    }));

    const agentHealth = lifecycleEvents.some((l) => l.type === 'agent_restarted')
      ? 'restarted'
      : interruptions > 0
        ? 'interrupted'
        : 'healthy';

    const doc = await RemoteAccessDetection.findOneAndUpdate(
      { sessionId: session._id, appId },
      {
        $setOnInsert: {
          examId: exam._id,
          companyId: exam.companyId,
          sessionId: session._id,
          candidateId: session.candidateId,
          appId,
          detectedAt: observedAt,
          'review.status': 'new',
        },
        $set: {
          application: String(primary.application || primary.processName || appId).slice(0, 160),
          category: String(primary.category || primary.type || 'remote_desktop').slice(0, 60),
          processName: String(procItem.processName || primary.processName || '').slice(0, 180),
          processIdentity: {
            pid: procItem.pid ? Number(procItem.pid) : undefined,
            ppid: procItem.ppid ? Number(procItem.ppid) : undefined,
            parentName: procItem.parentName || undefined,
            originalFilename: procItem.originalFilename || undefined,
            productName: procItem.productName || undefined,
            executablePath: procItem.executablePath || undefined,
            signerSubject: procItem.signerSubject || undefined,
            signerStatus: procItem.signerStatus || undefined,
          },
          sessionStage,
          confirmedSession: confirmed,
          agentHealth,
          monitoringInterruptions: interruptions,
          confidence: Math.max(computed.confidence, assess?.confidence || 0),
          riskScore: newScore,
          riskLevel: newLevel,
          signalWeights: computed.signalWeights,
          riskReasons: computed.contributingEvidence,
          explanation: computed.explanation,
          lastSeenAt: observedAt,
        },
        $addToSet: { detectionMethods: { $each: methods } },
        $push: {
          ...(netConns.length > 0 ? { networkConnections: { $each: netConns, $slice: -20 } } : {}),
          evidence: { $each: newEvidenceEntries, $slice: -40 },
        },
      },
      { upsert: true, new: true }
    );
    upsertedIncidents.push(doc);
  }

  securityBus.publish(exam.companyId, {
    type: 'remote_access_update',
    examId: String(exam._id),
    sessionId: String(session._id),
    remoteAssistanceRisk: newScore,
    remoteAssistanceLevel: newLevel,
    incidentsCount: upsertedIncidents.length,
    at: observedAt,
  });

  return {
    assessment: {
      previousScore,
      newScore,
      level: newLevel,
      confidence: computed.confidence,
      contributingEvidence: computed.contributingEvidence,
      signalWeights: computed.signalWeights,
      explanation: computed.explanation,
      timestamp: observedAt,
    },
    incidents: upsertedIncidents,
  };
}

module.exports = {
  DEFAULT_REMOTE_THRESHOLDS,
  SIGNAL_WEIGHTS,
  CORROBORATING_EVENT_TYPES,
  classifyRemoteRiskLevel,
  computeRemoteAssistanceScore,
  ingestAgentFindings,
};
