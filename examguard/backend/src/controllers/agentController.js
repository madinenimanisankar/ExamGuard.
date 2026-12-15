const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const env = require('../config/env');
const Exam = require('../models/Exam');
const ExamSession = require('../models/ExamSession');
const AgentHeartbeat = require('../models/AgentHeartbeat');
const eventQueue = require('../services/eventQueue');
const securityBus = require('../services/securityBus');
const remoteRisk = require('../services/remoteAssistanceRiskEngine');
const cache = require('../utils/cache');
const { HttpError, asyncHandler } = require('../utils/helpers');

const ALLOWED_AGENT_TYPES = [
  'remote_desktop',
  'prohibited_app',
  'screen_share',
  'agent_restarted',
  'network_recovered',
  'monitoring_interrupted',
];
const FINDING_DEDUP_MS = 60000;
const AGENT_TIMEOUT_MS = parseInt(process.env.AGENT_HEARTBEAT_TIMEOUT_MS || '30000', 10);
const MIN_AGENT_VERSION = process.env.MIN_AGENT_VERSION || '1.0.0';
const RECOMMENDED_AGENT_VERSION = '2.0.0';

const PLATFORM_SPECS = {
  win: {
    label: 'Windows (64-bit)',
    envUrlKey: 'agentDownloadWinUrl',
    files: ['ExamGuard-Agent-Setup.exe', 'examguard-agent.exe'],
  },
  mac: {
    label: 'macOS',
    envUrlKey: 'agentDownloadMacUrl',
    files: ['ExamGuard-Agent-Setup.dmg', 'examguard-agent-mac'],
  },
  linux: {
    label: 'Linux (x64)',
    envUrlKey: 'agentDownloadLinuxUrl',
    files: ['ExamGuard-Agent.AppImage', 'examguard-agent-linux'],
  },
};

function getAgentDistDir() {
  return process.env.AGENT_DIST_DIR || path.resolve(__dirname, '../../../agent/dist');
}

function resolvePlatformArtifact(platformKey) {
  const spec = PLATFORM_SPECS[platformKey];
  if (!spec) return null;

  const externalUrl = String(env[spec.envUrlKey] || '').trim();
  if (/^https?:\/\//i.test(externalUrl)) {
    const filename = path.basename(externalUrl.split('?')[0]) || spec.files[0];
    return {
      platform: platformKey,
      label: spec.label,
      available: true,
      external: true,
      filename,
      sizeBytes: null,
      downloadUrl: externalUrl,
      filePath: null,
    };
  }

  const distDir = getAgentDistDir();
  for (const fname of spec.files) {
    const full = path.join(distDir, fname);
    if (fs.existsSync(full)) {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.size > 0) {
        return {
          platform: platformKey,
          label: spec.label,
          available: true,
          external: false,
          filename: fname,
          sizeBytes: stat.size,
          downloadUrl: `/api/agent/download/${platformKey}`,
          filePath: full,
        };
      }
    }
  }

  return {
    platform: platformKey,
    label: spec.label,
    available: false,
    external: false,
    filename: spec.files[0],
    sizeBytes: null,
    downloadUrl: null,
    filePath: null,
  };
}

exports.installerInfo = asyncHandler(async (_req, res) => {
  const platforms = {};
  for (const key of Object.keys(PLATFORM_SPECS)) {
    const info = resolvePlatformArtifact(key);
    const { filePath, ...publicInfo } = info;
    platforms[key] = publicInfo;
  }
  res.json({
    agentVersion: RECOMMENDED_AGENT_VERSION,
    minAgentVersion: MIN_AGENT_VERSION,
    platforms,
    anyAvailable: Object.values(platforms).some((p) => p.available),
  });
});

exports.downloadInstaller = asyncHandler(async (req, res) => {
  const key = String(req.params.platform || '').toLowerCase();
  const artifact = resolvePlatformArtifact(key);
  if (!artifact) throw new HttpError(400, 'Unknown platform; expected win, mac, or linux');
  if (!artifact.available) {
    throw new HttpError(
      404,
      `Desktop Companion Agent installer for ${artifact.label} is not yet hosted or built on this server.`
    );
  }
  if (artifact.external) {
    return res.redirect(302, artifact.downloadUrl);
  }
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.download(artifact.filePath, artifact.filename);
});

exports.config = asyncHandler(async (req, res) => {
  const session = req.agentSession;
  const exam = await Exam.findById(session.examId).select('_id monitoring').lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  res.json({
    ok: true,
    serverNow: new Date(),
    minAgentVersion: MIN_AGENT_VERSION,
    recommendedAgentVersion: RECOMMENDED_AGENT_VERSION,
    registryVersion: '2026.12.14',
    scanIntervalMs: 5000,
    heartbeatIntervalMs: 8000,
    heartbeatTimeoutMs: AGENT_TIMEOUT_MS,
    prohibitedList: exam.monitoring?.prohibitedList || [],
    managedPolicy: exam.monitoring?.managedMode || { enabled: false, kioskRequired: false, approvedApps: [] },
    remoteAssistanceThresholds: exam.monitoring?.remoteAssistanceThresholds || { moderate: 20, elevated: 40, high: 60, critical: 80 },
  });
});

exports.heartbeat = asyncHandler(async (req, res) => {
  const session = req.agentSession;
  const now = new Date();
  const {
    platform,
    arch,
    agentVersion,
    registryVersion,
    hostnameHash,
    instanceId,
    seq,
    unexpectedRestart,
    pendingQueueCount,
    clientNow,
  } = req.body || {};

  const versionStr = String(agentVersion || '1.0.0').slice(0, 24);
  const instStr = String(instanceId || '').slice(0, 80);
  const hostInfo = {
    platform: String(platform || 'unknown').slice(0, 32),
    arch: String(arch || 'unknown').slice(0, 16),
    agentVersion: versionStr,
    registryVersion: String(registryVersion || '').slice(0, 32),
    hostnameHash: String(hostnameHash || '').slice(0, 64),
  };

  let clockSkewMs = 0;
  if (clientNow) {
    const parsedClient = new Date(clientNow).getTime();
    if (Number.isFinite(parsedClient)) clockSkewMs = now.getTime() - parsedClient;
  }

  const instanceChanged = Boolean(instStr && session.agentInstanceId && session.agentInstanceId !== instStr);
  const isRestart = Boolean(unexpectedRestart || instanceChanged);
  const hbStatus = isRestart ? 'restarted' : session.agentStatus === 'stale' ? 'recovered' : 'healthy';

  const updateFields = {
    agentStatus: 'active',
    agentLastSeenAt: now,
    agentHostInfo: hostInfo,
    agentLastVersion: versionStr,
    lastActivityAt: now,
  };
  if (instStr) updateFields.agentInstanceId = instStr;

  const [exam] = await Promise.all([
    Exam.findById(session.examId).select('_id companyId monitoring').lean(),
    ExamSession.updateOne({ _id: session._id }, { $set: updateFields }),
  ]);
  cache.del(`sess:${session._id}`);

  if (exam && mongoose.connection.readyState === 1) {
    AgentHeartbeat.create({
      sessionId: session._id,
      examId: exam._id,
      companyId: exam.companyId,
      candidateId: session.candidateId,
      instanceId: instStr,
      agentVersion: versionStr,
      registryVersion: hostInfo.registryVersion,
      platform: hostInfo.platform,
      arch: hostInfo.arch,
      hostnameHash: hostInfo.hostnameHash,
      status: hbStatus,
      lastSeq: Number(seq) || 0,
      clockSkewMs,
      pendingQueueCount: Number(pendingQueueCount) || 0,
      detail: isRestart ? 'Agent restarted during active session' : '',
      observedAt: now,
    }).catch(() => {});
  }

  if (exam) {
    securityBus.publish(exam.companyId, {
      type: 'session_update',
      examId: String(exam._id),
      sessionId: String(session._id),
      agentStatus: 'active',
      agentLastSeenAt: now,
      agentHealth: hbStatus,
    });
  }

  res.json({
    ok: true,
    agentStatus: 'active',
    agentHealth: hbStatus,
    clockSkewMs,
    versionSupported: true,
    scanIntervalMs: 5000,
    prohibitedList: exam?.monitoring?.prohibitedList || [],
    serverNow: now,
  });
});

async function processAgentEventSubmission(req, res) {
  const session = req.agentSession;
  const {
    eventId,
    instanceId,
    seq,
    observedAt,
    findings = [],
    sessionAssessments = [],
    lifecycleEvents = [],
  } = req.body || {};

  if (!Array.isArray(findings) && !Array.isArray(lifecycleEvents)) {
    throw new HttpError(400, 'findings or lifecycleEvents array is required');
  }
  if (findings.length === 0 && lifecycleEvents.length === 0) {
    throw new HttpError(400, 'findings array is required');
  }

  const evtIdStr = eventId ? String(eventId).slice(0, 140) : '';
  const instStr = instanceId ? String(instanceId).slice(0, 80) : '';
  const seqNum = seq != null ? Number(seq) : null;

  // Replay & duplicate event protection
  if (evtIdStr && Array.isArray(session.seenEventIds) && session.seenEventIds.includes(evtIdStr)) {
    return res.status(200).json({ ok: true, duplicate: true, accepted: 0, deduped: findings.length });
  }
  if (
    seqNum != null &&
    Number.isFinite(seqNum) &&
    instStr &&
    session.agentInstanceId === instStr &&
    seqNum <= (session.agentSequenceLast || 0)
  ) {
    return res.status(200).json({ ok: true, replayed: true, accepted: 0, deduped: findings.length });
  }

  const exam = await Exam.findById(session.examId).lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  const now = observedAt ? new Date(observedAt) : new Date();
  const sessionSet = { agentStatus: 'active', agentLastSeenAt: new Date(), lastActivityAt: new Date() };
  if (instStr) sessionSet.agentInstanceId = instStr;
  if (seqNum != null && Number.isFinite(seqNum)) sessionSet.agentSequenceLast = seqNum;

  const updateDoc = { $set: sessionSet };
  if (evtIdStr) {
    updateDoc.$push = { seenEventIds: { $each: [evtIdStr], $slice: -60 } };
  }
  await ExamSession.updateOne({ _id: session._id }, updateDoc);

  const accepted = [];
  for (const raw of findings.slice(0, 20)) {
    const type = String(raw?.type || '');
    if (!ALLOWED_AGENT_TYPES.includes(type)) continue;
    const processName = String(raw?.processName || raw?.detail || 'unknown').slice(0, 120);
    const dedupKey = `agent:dedup:${session._id}:${type}:${processName.toLowerCase()}`;
    if (cache.get(dedupKey)) continue;
    cache.set(dedupKey, true, FINDING_DEDUP_MS);

    accepted.push({
      type,
      source: 'agent',
      occurredAt: raw?.occurredAt ? new Date(raw.occurredAt) : now,
      meta: {
        processName,
        appId: raw?.appId ? String(raw.appId).slice(0, 80) : undefined,
        application: raw?.application ? String(raw.application).slice(0, 120) : undefined,
        sessionStage: raw?.sessionStage ? String(raw.sessionStage).slice(0, 40) : undefined,
        check: String(raw?.check || 'os_process').slice(0, 40),
        port: raw?.port ? Number(raw.port) : undefined,
        pid: raw?.pid ? Number(raw.pid) : undefined,
        originalFilename: raw?.originalFilename ? String(raw.originalFilename).slice(0, 120) : undefined,
        productName: raw?.productName ? String(raw.productName).slice(0, 120) : undefined,
        executablePath: raw?.executablePath ? String(raw.executablePath).slice(0, 260) : undefined,
        confidence: raw?.confidence != null ? Number(raw.confidence) : undefined,
        detail: String(raw?.detail || `${processName} detected by Companion Agent`).slice(0, 350),
      },
    });
  }

  for (const le of lifecycleEvents.slice(0, 5)) {
    const ltype = String(le?.type || '');
    if (!['agent_restarted', 'network_recovered', 'monitoring_interrupted'].includes(ltype)) continue;
    accepted.push({
      type: ltype,
      source: 'agent',
      occurredAt: now,
      meta: {
        processName: 'examguard-agent',
        check: 'agent_lifecycle',
        detail: String(le?.detail || ltype).slice(0, 300),
      },
    });
  }

  if (accepted.length > 0) {
    await eventQueue.enqueue({ exam, session, items: accepted });
  }

  let assessmentOut = null;
  if (mongoose.connection.readyState === 1 && (findings.length > 0 || lifecycleEvents.length > 0)) {
    assessmentOut = await remoteRisk
      .ingestAgentFindings({
        exam,
        session,
        findings,
        sessionAssessments,
        lifecycleEvents,
        seq: seqNum || 0,
        observedAt: now,
      })
      .catch(() => null);
  }

  return res.status(202).json({
    ok: true,
    accepted: accepted.length,
    deduped: Math.max(0, Math.min(findings.length, 20) - accepted.length),
    ...(assessmentOut ? { remoteAssistanceRisk: assessmentOut.assessment } : {}),
  });
}

exports.telemetry = asyncHandler(processAgentEventSubmission);
exports.securityEvents = asyncHandler(processAgentEventSubmission);
