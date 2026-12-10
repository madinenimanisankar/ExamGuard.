const fs = require('fs');
const path = require('path');
const env = require('../config/env');
const Exam = require('../models/Exam');
const ExamSession = require('../models/ExamSession');
const eventQueue = require('../services/eventQueue');
const securityBus = require('../services/securityBus');
const cache = require('../utils/cache');
const { HttpError, asyncHandler } = require('../utils/helpers');

const ALLOWED_AGENT_TYPES = ['remote_desktop', 'prohibited_app', 'screen_share'];
const FINDING_DEDUP_MS = 60000;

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
    agentVersion: '1.0.0',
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

exports.heartbeat = asyncHandler(async (req, res) => {
  const session = req.agentSession;
  const now = new Date();
  const { platform, arch, agentVersion, hostnameHash } = req.body || {};

  const hostInfo = {
    platform: String(platform || 'unknown').slice(0, 32),
    arch: String(arch || 'unknown').slice(0, 16),
    agentVersion: String(agentVersion || '1.0.0').slice(0, 24),
    hostnameHash: String(hostnameHash || '').slice(0, 64),
  };

  const [exam] = await Promise.all([
    Exam.findById(session.examId).select('_id companyId monitoring').lean(),
    ExamSession.updateOne(
      { _id: session._id },
      { $set: { agentStatus: 'active', agentLastSeenAt: now, agentHostInfo: hostInfo, lastActivityAt: now } }
    ),
  ]);
  cache.del(`sess:${session._id}`);

  if (exam) {
    securityBus.publish(exam.companyId, {
      type: 'session_update',
      examId: String(exam._id),
      sessionId: String(session._id),
      agentStatus: 'active',
      agentLastSeenAt: now,
    });
  }

  res.json({
    ok: true,
    agentStatus: 'active',
    scanIntervalMs: 5000,
    prohibitedList: exam?.monitoring?.prohibitedList || [],
    serverNow: now,
  });
});

exports.telemetry = asyncHandler(async (req, res) => {
  const session = req.agentSession;
  const { findings } = req.body || {};
  if (!Array.isArray(findings) || findings.length === 0) {
    throw new HttpError(400, 'findings array is required');
  }

  const exam = await Exam.findById(session.examId).lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  const now = new Date();
  await ExamSession.updateOne(
    { _id: session._id },
    { $set: { agentStatus: 'active', agentLastSeenAt: now, lastActivityAt: now } }
  );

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
        check: String(raw?.check || 'os_process').slice(0, 40),
        port: raw?.port ? Number(raw.port) : undefined,
        detail: String(raw?.detail || `${processName} detected by Companion Agent`).slice(0, 300),
      },
    });
  }

  if (accepted.length > 0) {
    await eventQueue.enqueue({ exam, session, items: accepted });
  }

  res.status(202).json({
    ok: true,
    accepted: accepted.length,
    deduped: Math.max(0, Math.min(findings.length, 20) - accepted.length),
  });
});
