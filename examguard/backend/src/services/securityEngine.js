// Layer C of the monitoring design: server-side security-event processing and
// the rule-based behavioral analysis engine (Layer B inputs arrive as events).
// Every alert is explainable: reasons[] records each contributing signal.
const crypto = require('crypto');
const SecurityEvent = require('../models/SecurityEvent');
const SecurityAlert = require('../models/SecurityAlert');
const ExamSession = require('../models/ExamSession');
const securityBus = require('./securityBus');

const WINDOW_MINUTES = 15;
const PER_TYPE_CAP = 5;

const EVENT_TYPES = {
  tab_hidden: 'Left the exam tab',
  window_blur: 'Exam window lost focus',
  fullscreen_exit: 'Exited full-screen mode',
  copy_attempt: 'Copy attempt inside the exam',
  paste_attempt: 'Paste attempt inside the exam',
  cut_attempt: 'Cut attempt inside the exam',
  right_click: 'Context menu (right-click) inside the exam',
  shortcut_attempt: 'Blocked/monitored keyboard shortcut attempt',
  page_unload: 'Exam page refreshed or closed',
  multi_tab: 'Multiple exam tabs/windows detected',
  multi_device: 'Concurrent exam session opened from another browser or device',
  multi_monitor: 'Extended/multiple monitor indicator',
  camera_obscured: 'Webcam feed covered or too dark',
  camera_lost: 'Webcam stream lost or revoked',
  face_missing: 'Candidate face not detected in webcam frame',
  multiple_faces: 'Multiple faces detected in webcam frame',
  head_pose_away: 'Candidate looking away from screen (head-pose tracking)',
  audio_activity: 'Sustained voice/audio activity detected',
  mic_lost: 'Microphone stream lost or revoked',
  agent_disconnected: 'Desktop Companion Agent disconnected during active exam',
  monitoring_interrupted: 'MONITORING_INTERRUPTED: Desktop Companion Agent stopped reporting',
  agent_restarted: 'Desktop Companion Agent restarted during active exam',
  network_recovered: 'Desktop Companion Agent recovered network connectivity',
  network_offline: 'Network connection interrupted',
  prohibited_app: 'Prohibited application indicator',
  remote_desktop: 'Remote desktop application indicator',
  remote_site_access: 'Remote desktop web domain accessed during examination',
  screen_share: 'Screen sharing application indicator',
  heartbeat: 'Session heartbeat',
};

const EVENT_CATEGORIES = {
  tab_hidden: 'focus',
  window_blur: 'focus',
  fullscreen_exit: 'focus',
  copy_attempt: 'clipboard',
  paste_attempt: 'clipboard',
  cut_attempt: 'clipboard',
  right_click: 'input',
  shortcut_attempt: 'input',
  page_unload: 'navigation',
  multi_tab: 'navigation',
  multi_device: 'navigation',
  multi_monitor: 'environment',
  camera_obscured: 'environment',
  camera_lost: 'environment',
  face_missing: 'environment',
  multiple_faces: 'environment',
  head_pose_away: 'environment',
  audio_activity: 'environment',
  mic_lost: 'environment',
  agent_disconnected: 'agent',
  monitoring_interrupted: 'agent',
  agent_restarted: 'agent',
  network_recovered: 'connectivity',
  network_offline: 'connectivity',
  prohibited_app: 'os_process',
  remote_desktop: 'os_process',
  remote_site_access: 'browser_extension',
  screen_share: 'os_process',
};

const SIMULATION_TYPES = ['prohibited_app', 'remote_desktop', 'screen_share'];
const DEFAULT_WEIGHTS = {
  tab_hidden: 10,
  window_blur: 8,
  fullscreen_exit: 20,
  copy_attempt: 5,
  paste_attempt: 5,
  cut_attempt: 5,
  right_click: 3,
  shortcut_attempt: 8,
  page_unload: 10,
  multi_tab: 25,
  multi_device: 35,
  multi_monitor: 10,
  camera_obscured: 40,
  camera_lost: 40,
  face_missing: 25,
  multiple_faces: 45,
  head_pose_away: 25,
  audio_activity: 22,
  mic_lost: 25,
  agent_disconnected: 45,
  monitoring_interrupted: 15,
  agent_restarted: 10,
  network_recovered: 0,
  network_offline: 0,
  prohibited_app: 70,
  remote_desktop: 80,
  remote_site_access: 25,
  screen_share: 60,
};
const DEFAULT_THRESHOLDS = { medium: 40, high: 70, critical: 90 };

function levelFor(score, th) {
  if (score >= th.critical) return 'critical';
  if (score >= th.high) return 'high';
  if (score >= th.medium) return 'medium';
  return 'low';
}

// Deduplicates correlated tab_hidden + window_blur pairs within 1.5s so a single
// tab switch is not double-counted or given an artificial multi-signal bonus.
function countEffectiveEvents(events) {
  const counts = {};
  const tabHiddenTimes = [];
  for (const e of events) {
    if (e.type === 'tab_hidden') tabHiddenTimes.push(new Date(e.occurredAt).getTime());
  }
  for (const e of events) {
    if (e.type === 'window_blur') {
      const t = new Date(e.occurredAt).getTime();
      const paired = tabHiddenTimes.some((ht) => Math.abs(t - ht) <= 1500);
      if (paired) continue;
    }
    counts[e.type] = (counts[e.type] || 0) + 1;
  }
  return counts;
}

async function computeAndPersistRisk({ exam, session, recent, latestAt, fallbackType }) {
  const weights = { ...DEFAULT_WEIGHTS, ...(exam.monitoring?.weights || {}) };
  const th = { ...DEFAULT_THRESHOLDS, ...(exam.monitoring?.thresholds || {}) };
  const counts = countEffectiveEvents(recent);

  let rawScore = 0;
  const reasons = [];
  const activeCategories = new Set();
  for (const [t, c] of Object.entries(counts)) {
    const w = weights[t] || 0;
    if (w <= 0) continue;
    const capped = Math.min(c, PER_TYPE_CAP);
    rawScore += w * capped;
    if (EVENT_CATEGORIES[t]) activeCategories.add(EVENT_CATEGORIES[t]);
    reasons.push(`${EVENT_TYPES[t] || t}: ${c} event(s) in the last ${WINDOW_MINUTES} minutes (+${w * capped})`);
  }
  if (activeCategories.size >= 2) {
    rawScore += 10;
    reasons.push('Multiple signal categories correlated (+10)');
  }

  const score = Math.min(100, Math.round(rawScore));
  const level = levelFor(score, th);
  const existingAlert = await SecurityAlert.findOne({ sessionId: session._id, status: { $in: ['new', 'under_review'] } });
  let alert = existingAlert;
  let newAlertCreated = false;

  if (score >= th.medium) {
    const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || fallbackType || 'mixed';
    const evidence = recent.slice(0, 10).map((e) => ({
      eventId: e._id,
      eventType: e.type,
      source: e.source,
      at: e.occurredAt,
      meta: e.meta || {},
    }));
    if (existingAlert) {
      existingAlert.riskScore = Math.max(existingAlert.riskScore || 0, score);
      existingAlert.riskLevel = levelFor(existingAlert.riskScore, th);
      existingAlert.reasons = reasons;
      existingAlert.evidence = evidence;
      existingAlert.category = dominant;
      await existingAlert.save();
      alert = existingAlert;
    } else {
      alert = await SecurityAlert.create({
        examId: exam._id,
        companyId: exam.companyId,
        sessionId: session._id,
        candidateId: session.candidateId,
        category: dominant,
        riskScore: score,
        riskLevel: level,
        reasons,
        evidence,
        status: 'new',
      });
      newAlertCreated = true;
    }
  }

  const peakRiskScore = Math.max(session.peakRiskScore || 0, session.riskScore || 0, score);
  const update = {
    $set: {
      riskScore: score,
      peakRiskScore,
      lastActivityAt: latestAt,
      ...(session.lastEventHash ? { lastEventHash: session.lastEventHash, forensicSeq: session.forensicSeq || 0 } : {}),
    },
    ...(newAlertCreated ? { $inc: { alertsCount: 1 } } : {}),
  };
  await ExamSession.updateOne({ _id: session._id }, update);

  securityBus.publish(exam.companyId, {
    type: alert ? 'alert_update' : 'session_update',
    examId: String(exam._id),
    sessionId: String(session._id),
    riskScore: score,
    peakRiskScore,
    level,
    alertsCount: (session.alertsCount || 0) + (newAlertCreated ? 1 : 0),
    alertId: alert ? String(alert._id) : null,
    lastActivityAt: latestAt,
  });

  return { riskScore: score, peakRiskScore, level, alert };
}

async function recomputeSessionRisk({ exam, session, latestAt }) {
  const since = new Date(latestAt.getTime() - WINDOW_MINUTES * 60000);
  const recent = await SecurityEvent.find({
    sessionId: session._id,
    type: { $nin: ['heartbeat', 'network_offline'] },
    occurredAt: { $gte: since },
  })
    .select('_id type source occurredAt meta')
    .sort({ occurredAt: -1 })
    .limit(100)
    .lean();
  return computeAndPersistRisk({ exam, session, recent, latestAt });
}

function computeForensicEventHash({ prevHash, sessionId, chainSeq, type, source, serverReceivedAt, meta }) {
  const canonicalMeta = JSON.stringify(meta || {}, Object.keys(meta || {}).sort());
  const payload = `${prevHash}|${sessionId}|${chainSeq}|${type}|${source}|${new Date(serverReceivedAt).toISOString()}|${canonicalMeta}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

async function processSecurityBatch({ exam, session, items }) {
  if (!items || !items.length) return { events: [], riskScore: session.riskScore || 0, level: 'low', alert: null };

  const latestAt = items.reduce((m, it) => (it.occurredAt > m ? it.occurredAt : m), items[0].occurredAt);
  const nonHeartbeats = items.filter((it) => it.type !== 'heartbeat');

  let prevHash = session.lastEventHash || 'GENESIS';
  let seq = Number(session.forensicSeq || 0);
  const serverNow = new Date();

  const docs = items.map((it) => {
    if (it.type === 'heartbeat') {
      return {
        examId: exam._id,
        sessionId: session._id,
        candidateId: session.candidateId,
        type: it.type,
        source: it.source,
        detectionMethod: it.meta?.check || it.source,
        occurredAt: it.occurredAt,
        serverReceivedAt: serverNow,
        meta: it.meta || {},
        processedAt: serverNow,
      };
    }
    seq += 1;
    const eventHash = computeForensicEventHash({
      prevHash,
      sessionId: String(session._id),
      chainSeq: seq,
      type: it.type,
      source: it.source,
      serverReceivedAt: serverNow,
      meta: it.meta || {},
    });
    const doc = {
      examId: exam._id,
      sessionId: session._id,
      candidateId: session.candidateId,
      type: it.type,
      source: it.source,
      detectionMethod: it.meta?.check || it.source,
      occurredAt: it.occurredAt,
      serverReceivedAt: serverNow,
      chainSeq: seq,
      prevHash,
      eventHash,
      meta: it.meta || {},
      processedAt: serverNow,
    };
    prevHash = eventHash;
    return doc;
  });

  session.lastEventHash = prevHash;
  session.forensicSeq = seq;

  if (nonHeartbeats.length === 0) {
    await Promise.all([
      SecurityEvent.insertMany(docs, { ordered: false }),
      ExamSession.updateOne({ _id: session._id }, { $set: { lastActivityAt: latestAt } }),
    ]);
    securityBus.publish(exam.companyId, {
      type: 'heartbeat',
      examId: String(exam._id),
      sessionId: String(session._id),
      lastActivityAt: latestAt,
    });
    return { events: docs, riskScore: session.riskScore || 0, level: levelFor(session.riskScore || 0, { ...DEFAULT_THRESHOLDS, ...(exam.monitoring?.thresholds || {}) }), alert: null };
  }

  const since = new Date(latestAt.getTime() - WINDOW_MINUTES * 60000);
  const [inserted, priorRecent] = await Promise.all([
    SecurityEvent.insertMany(docs, { ordered: false }),
    SecurityEvent.find({
      sessionId: session._id,
      type: { $nin: ['heartbeat', 'network_offline'] },
      occurredAt: { $gte: since },
    })
      .select('_id type source occurredAt meta')
      .sort({ occurredAt: -1 })
      .limit(100)
      .lean(),
  ]);

  const seenIds = new Set(priorRecent.map((e) => String(e._id)));
  const recent = [...priorRecent];
  for (const ins of inserted) {
    if (ins.type !== 'heartbeat' && ins.type !== 'network_offline' && !seenIds.has(String(ins._id))) {
      recent.unshift({ _id: ins._id, type: ins.type, source: ins.source, occurredAt: ins.occurredAt, meta: ins.meta });
    }
  }
  recent.sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));

  const res = await computeAndPersistRisk({ exam, session, recent, latestAt, fallbackType: nonHeartbeats[0].type });
  return { events: inserted, ...res };
}

async function processSecurityEvent({ exam, session, type, source, meta, occurredAt }) {
  const res = await processSecurityBatch({
    exam,
    session,
    items: [{ type, source, meta, occurredAt }],
  });
  return { event: res.events[0], riskScore: res.riskScore, peakRiskScore: res.peakRiskScore, level: res.level, alert: res.alert };
}

module.exports = { EVENT_TYPES, SIMULATION_TYPES, DEFAULT_WEIGHTS, DEFAULT_THRESHOLDS, processSecurityEvent, processSecurityBatch, recomputeSessionRisk };
