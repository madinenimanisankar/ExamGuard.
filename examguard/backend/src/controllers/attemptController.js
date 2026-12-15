const crypto = require('crypto');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const Registration = require('../models/Registration');
const Submission = require('../models/Submission');
const MediaCapture = require('../models/MediaCapture');
const mediaStorage = require('../services/mediaStorage');
const evaluator = require('../services/evaluator');
const securityEngine = require('../services/securityEngine');
const securityBus = require('../services/securityBus');
const aiInvestigationService = require('../services/aiInvestigationService');
const { finalizeSessionSubmissions } = require('../services/sessionSweeper');
const cache = require('../utils/cache');
const { signAgentToken } = require('../middleware/auth');
const { HttpError, asyncHandler, logAuditAsync } = require('../utils/helpers');

const SUBMIT_GRACE_SECONDS = 60;
const AGENT_STALE_MS = 35000;

async function resolveAgentState(exam, session, now = new Date()) {
  const agentRequired = Boolean(exam?.monitoring?.agentRequired);
  let status = session.agentStatus || 'not_connected';
  if (status === 'active') {
    const lastMs = session.agentLastSeenAt ? new Date(session.agentLastSeenAt).getTime() : 0;
    if (!lastMs || now.getTime() - lastMs > AGENT_STALE_MS) {
      status = 'stale';
      const flipped = await ExamSession.findOneAndUpdate(
        { _id: session._id, agentStatus: 'active' },
        { $set: { agentStatus: 'stale' } }
      );
      if (flipped) {
        session.agentStatus = 'stale';
        securityEngine
          .processSecurityEvent({
            exam,
            session,
            type: 'agent_disconnected',
            source: 'agent',
            meta: { detail: 'Companion Agent heartbeat timed out (>35s)' },
            occurredAt: now,
          })
          .catch(() => {});
      }
    }
  }
  return { agentRequired, agentStatus: status, agentLastSeenAt: session.agentLastSeenAt || null };
}

function extractClientLockId(req) {
  const raw = req.headers?.['x-exam-client-id'] || req.body?.clientLockId;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 80);
  return trimmed || null;
}

function computeSectionDeadline(exam, session) {
  const sections = exam?.sections || [];
  if (!sections.length) return null;
  const idx = session.currentSection || 0;
  const sec = sections[idx];
  if (!sec || !sec.timeLimitMinutes) return null;
  const startedMap = session.sectionStartedAt;
  const rawStart = startedMap?.get ? startedMap.get(String(idx)) : startedMap?.[String(idx)];
  const secStart = rawStart ? new Date(rawStart) : new Date(session.startedAt);
  const rawEnd = new Date(secStart.getTime() + Number(sec.timeLimitMinutes) * 60000);
  return new Date(Math.min(rawEnd.getTime(), new Date(session.endsAt).getTime()));
}

async function checkClientLock(req, exam, session, incomingId) {
  if (!incomingId) return;
  if (!session.clientLockId) {
    session.clientLockId = incomingId;
    await ExamSession.updateOne({ _id: session._id }, { $set: { clientLockId: incomingId } });
    return;
  }
  if (session.clientLockId !== incomingId) {
    const prev = session.clientLockId;
    session.clientLockId = incomingId;
    await ExamSession.updateOne({ _id: session._id }, { $set: { clientLockId: incomingId } });
    cache.del(`sess:${session._id}`);
    securityEngine
      .processSecurityEvent({
        exam,
        session,
        type: 'multi_device',
        source: 'browser',
        meta: { detail: `Session switched client (${prev.slice(0, 8)} -> ${incomingId.slice(0, 8)})` },
        occurredAt: new Date(),
      })
      .catch(() => {});
  }
}

function hashOrderKey(seed) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex');
}

function orderQuestionsAndOptionsForSession(questions, sessionId) {
  const sid = String(sessionId || '');
  if (!sid || !Array.isArray(questions) || questions.length === 0) return questions;

  // Deterministic per-candidate shuffle within each section so section timing remains valid
  // while neighboring students never share question or A/B/C/D option order.
  const ordered = [...questions].sort((a, b) => {
    const secA = Number(a.section || 0);
    const secB = Number(b.section || 0);
    if (secA !== secB) return secA - secB;
    const ka = hashOrderKey(`${sid}:${a.id}`);
    const kb = hashOrderKey(`${sid}:${b.id}`);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  return ordered.map((q) => {
    if ((q.type === 'mcq' || q.type === 'aptitude') && Array.isArray(q.options) && q.options.length > 1) {
      const optionOrder = q.options
        .map((_, idx) => ({ idx, k: hashOrderKey(`${sid}:${q.id}:${idx}`) }))
        .sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0))
        .map((x) => x.idx);
      return { ...q, optionOrder };
    }
    return q;
  });
}

function sanitizeQuestion(q) {
  const out = {
    id: q._id, type: q.type, section: q.section, text: q.text, marks: q.marks, negativeMarks: q.negativeMarks, order: q.order,
  };
  if (q.type === 'mcq' || q.type === 'aptitude') out.options = q.options;
  if (q.type === 'coding') {
    out.problem = {
      statement: q.problem?.statement || '',
      inputFormat: q.problem?.inputFormat || '',
      outputFormat: q.problem?.outputFormat || '',
      constraints: q.problem?.constraints || '',
      examples: q.problem?.examples || [],
      languages: q.problem?.languages || ['javascript'],
      timeLimitSeconds: q.problem?.timeLimitSeconds || 5,
    };
  }
  // NOTE: correctIndex, modelAnswer and hidden test cases are never sent to the browser.
  return out;
}

async function loadOwnSession(req) {
  const session = await ExamSession.findById(req.params.id);
  if (!session || String(session.candidateId) !== String(req.user._id)) throw new HttpError(404, 'Exam session not found');
  return session;
}

async function loadExamAndQuestionsCached(examId) {
  const examKey = `exam:pub:${examId}`;
  const qKey = `questions:pub:${examId}`;
  let exam = cache.get(examKey);
  let questions = cache.get(qKey);
  if (!exam || !questions) {
    const [freshExam, rawQuestions] = await Promise.all([
      exam ? Promise.resolve(exam) : Exam.findById(examId).lean(),
      questions ? Promise.resolve(null) : Question.find({ examId }).sort({ order: 1 }).lean(),
    ]);
    exam = freshExam;
    if (exam) cache.set(examKey, exam, 15000);
    if (!questions && rawQuestions) {
      questions = rawQuestions.map(sanitizeQuestion);
      cache.set(qKey, questions, 30000);
    }
  }
  return { exam, questions: questions || [] };
}

exports.start = asyncHandler(async (req, res) => {
  const { exam, questions } = await loadExamAndQuestionsCached(req.params.examId);
  if (!exam || exam.status !== 'published') throw new HttpError(409, 'This examination is not open');
  const now = new Date();
  if (now < new Date(exam.startAt)) throw new HttpError(409, `This examination opens on ${new Date(exam.startAt).toISOString()}`);
  if (now > new Date(exam.endAt)) throw new HttpError(409, 'The examination window has closed');

  const [registration, existingSession] = await Promise.all([
    Registration.findOne({ examId: exam._id, candidateId: req.user._id }).select('_id').lean(),
    ExamSession.findOne({ examId: exam._id, candidateId: req.user._id }),
  ]);
  if (!registration) throw new HttpError(403, 'You are not registered for this examination');

  const clientLockId = extractClientLockId(req);
  let session = existingSession;
  let answers = {};
  if (session) {
    if (session.status === 'submitted') throw new HttpError(409, 'You have already submitted this examination');
    if (session.endsAt > now) {
      await checkClientLock(req, exam, session, clientLockId);
      const subs = await Submission.find({ sessionId: session._id }).select('questionId answer').lean();
      answers = Object.fromEntries(subs.map((s) => [String(s.questionId), { selected: s.answer?.selected ?? null, code: s.answer?.code || '', language: s.answer?.language || '', text: s.answer?.text || '' }]));
    } else {
      session.status = 'expired';
      await session.save();
      throw new HttpError(409, 'Your examination time is over');
    }
  } else {
    const endsAt = new Date(Math.min(now.getTime() + exam.durationMinutes * 60000, new Date(exam.endAt).getTime()));
    const secStart = exam.sections?.length ? { '0': now } : {};
    session = await ExamSession.create({
      examId: exam._id,
      candidateId: req.user._id,
      registrationId: registration._id,
      startedAt: now,
      endsAt,
      clientLockId,
      currentSection: 0,
      sectionStartedAt: secStart,
    });
    logAuditAsync(req, 'attempt.start', { targetType: 'exam', targetId: exam._id });
  }
  const sectionEndsAt = computeSectionDeadline(exam, session);
  const agentState = await resolveAgentState(exam, session, now);
  res.json({
    session: {
      id: session._id,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      status: session.status,
      currentSection: session.currentSection || 0,
      sectionEndsAt,
      agentStatus: agentState.agentStatus,
      agentLastSeenAt: agentState.agentLastSeenAt,
    },
    agentPairingToken: signAgentToken(req.user, session),
    serverNow: now,
    exam: {
      id: exam._id,
      title: exam.title,
      durationMinutes: exam.durationMinutes,
      sections: exam.sections,
      monitoring: {
        fullscreenRequired: exam.monitoring?.fullscreenRequired || false,
        agentRequired: agentState.agentRequired,
        mediaRequired: exam.monitoring?.mediaRequired !== false,
        managedMode: exam.monitoring?.managedMode || { enabled: false, kioskRequired: false, approvedApps: [] },
      },
    },
    questions: orderQuestionsAndOptionsForSession(questions, session._id),
    answers,
  });
});

exports.getSession = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status === 'active' && session.endsAt < now) {
    session.status = 'expired';
    await session.save();
  }
  const [{ exam, questions: sanitizedQuestions }, subs] = await Promise.all([
    loadExamAndQuestionsCached(session.examId),
    Submission.find({ sessionId: session._id }).select('questionId answer').lean(),
  ]);
  await checkClientLock(req, exam, session, extractClientLockId(req));
  const questions = sanitizedQuestions;
  const answers = Object.fromEntries(subs.map((s) => [String(s.questionId), { selected: s.answer?.selected ?? null, code: s.answer?.code || '', language: s.answer?.language || '', text: s.answer?.text || '' }]));
  const sectionEndsAt = computeSectionDeadline(exam, session);
  const agentState = await resolveAgentState(exam, session, now);
  res.json({
    session: {
      id: session._id,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      status: session.status,
      currentSection: session.currentSection || 0,
      sectionEndsAt,
      agentStatus: agentState.agentStatus,
      agentLastSeenAt: agentState.agentLastSeenAt,
    },
    agentPairingToken: signAgentToken(req.user, session),
    serverNow: now,
    exam: {
      id: exam._id,
      title: exam.title,
      durationMinutes: exam.durationMinutes,
      sections: exam.sections,
      monitoring: {
        fullscreenRequired: exam.monitoring?.fullscreenRequired || false,
        agentRequired: agentState.agentRequired,
        mediaRequired: exam.monitoring?.mediaRequired !== false,
        managedMode: exam.monitoring?.managedMode || { enabled: false, kioskRequired: false, approvedApps: [] },
      },
    },
    questions: orderQuestionsAndOptionsForSession(questions, session._id),
    answers,
  });
});

exports.agentStatus = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const key = `exam:pub:${session.examId}`;
  let exam = cache.get(key);
  if (!exam) {
    exam = await Exam.findById(session.examId).select('_id companyId monitoring').lean();
    if (exam) cache.set(key, exam, 15000);
  }
  const state = await resolveAgentState(exam, session, new Date());
  res.json(state);
});

exports.agentToken = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  if (session.status !== 'active') throw new HttpError(409, 'This exam session is no longer active');
  res.json({ agentPairingToken: signAgentToken(req.user, session) });
});

exports.saveAnswer = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status !== 'active' || session.endsAt < now) throw new HttpError(409, 'This exam session is no longer active');
  const { questionId, answer } = req.body || {};
  const [q, loaded] = await Promise.all([
    Question.findOne({ _id: questionId, examId: session.examId }).select('marks section').lean(),
    loadExamAndQuestionsCached(session.examId),
  ]);
  if (!q) throw new HttpError(404, 'Question not found in this examination');
  const exam = loaded?.exam;
  const agentState = await resolveAgentState(exam, session, now);
  if (agentState.agentRequired && agentState.agentStatus !== 'active') {
    throw new HttpError(403, 'ExamGuard Desktop Companion Agent must be running and connected before saving answers');
  }
  if (exam?.sections?.some((s) => s.timeLimitMinutes > 0)) {
    const curSec = session.currentSection || 0;
    if ((q.section || 0) !== curSec) {
      throw new HttpError(409, 'This question belongs to a different section and cannot be edited right now');
    }
    const secEnd = computeSectionDeadline(exam, session);
    if (secEnd && now.getTime() > secEnd.getTime() + 5000) {
      throw new HttpError(409, 'Time for the current section has expired');
    }
  }
  await checkClientLock(req, exam, session, extractClientLockId(req));
  const clean = {
    selected: answer?.selected == null ? null : Number(answer.selected),
    code: String(answer?.code || '').slice(0, 50000),
    language: evaluator.SUPPORTED_LANGUAGES.includes(answer?.language) ? answer.language : 'javascript',
    text: String(answer?.text || '').slice(0, 20000),
  };
  const timeDelta = Math.min(300, Math.max(0, parseInt(req.body?.timeSpentDelta || '0', 10) || 0));
  await Promise.all([
    Submission.findOneAndUpdate(
      { sessionId: session._id, questionId: q._id },
      {
        $set: { answer: clean, status: 'saved', maxScore: q.marks, candidateId: req.user._id, examId: session.examId, answeredAt: now },
        ...(timeDelta > 0 ? { $inc: { timeSpentSeconds: timeDelta } } : {}),
      },
      { upsert: true }
    ),
    ExamSession.updateOne({ _id: session._id }, { $set: { lastActivityAt: now } }),
  ]);
  res.json({ saved: true, serverNow: now });
});

exports.syncOffline = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status !== 'active' || session.endsAt < now) {
    throw new HttpError(409, 'Examination deadline passed; buffered offline answers cannot modify closed sessions');
  }
  const { idempotencyKey, items } = req.body || {};
  const cleanKey = idempotencyKey ? String(idempotencyKey).slice(0, 100) : '';
  if (cleanKey && Array.isArray(session.seenSyncKeys) && session.seenSyncKeys.includes(cleanKey)) {
    return res.json({ synced: 0, duplicate: true, serverNow: now });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.json({ synced: 0, duplicate: false, serverNow: now });
  }

  const questions = await Question.find({ examId: session.examId }).select('_id marks section').lean();
  const qMap = new Map(questions.map((q) => [String(q._id), q]));
  const ops = [];
  for (const item of items.slice(0, 50)) {
    const q = qMap.get(String(item?.questionId || ''));
    if (!q) continue;
    const ans = item.answer || {};
    const clean = {
      selected: ans.selected == null ? null : Number(ans.selected),
      code: String(ans.code || '').slice(0, 50000),
      language: evaluator.SUPPORTED_LANGUAGES.includes(ans.language) ? ans.language : 'javascript',
      text: String(ans.text || '').slice(0, 20000),
    };
    const delta = Math.min(600, Math.max(0, parseInt(item.timeSpentDelta || '0', 10) || 0));
    ops.push(
      Submission.findOneAndUpdate(
        { sessionId: session._id, questionId: q._id },
        {
          $set: { answer: clean, status: 'saved', maxScore: q.marks, candidateId: req.user._id, examId: session.examId, answeredAt: now },
          ...(delta > 0 ? { $inc: { timeSpentSeconds: delta } } : {}),
        },
        { upsert: true }
      )
    );
  }
  await Promise.all(ops);
  const nextKeys = cleanKey ? [...(session.seenSyncKeys || []), cleanKey].slice(-100) : (session.seenSyncKeys || []);
  await ExamSession.updateOne(
    { _id: session._id },
    { $set: { lastActivityAt: now, seenSyncKeys: nextKeys } }
  );
  res.json({ synced: ops.length, duplicate: false, serverNow: now });
});

exports.adaptiveNext = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status !== 'active' || session.endsAt < now) {
    throw new HttpError(409, 'This exam session is no longer active');
  }
  const [exam, questions, subs] = await Promise.all([
    Exam.findById(session.examId).select('_id adaptiveMode sections').lean(),
    Question.find({ examId: session.examId }).sort({ order: 1 }).lean(),
    Submission.find({ sessionId: session._id }).select('questionId answer').lean(),
  ]);
  const subMap = new Map(subs.map((s) => [String(s.questionId), s]));

  // Compute running accuracy on answered MCQ/aptitude questions to pick next difficulty tier
  let checked = 0;
  let correct = 0;
  for (const q of questions) {
    const s = subMap.get(String(q._id));
    if (s && (q.type === 'mcq' || q.type === 'aptitude') && s.answer?.selected != null) {
      checked += 1;
      if (Number(s.answer.selected) === Number(q.correctIndex)) correct += 1;
    }
  }
  const accuracy = checked > 0 ? correct / checked : 0.5;
  const targetDiff = !exam?.adaptiveMode ? null : accuracy >= 0.75 ? 'hard' : accuracy >= 0.4 ? 'medium' : 'easy';

  const unanswered = questions.filter((q) => !subMap.has(String(q._id)));
  const preferred = targetDiff ? unanswered.find((q) => (q.difficulty || 'medium') === targetDiff) : null;
  const nextQ = preferred || unanswered[0] || null;
  res.json({
    adaptiveMode: Boolean(exam?.adaptiveMode),
    recommendedDifficulty: targetDiff,
    nextQuestionId: nextQ ? String(nextQ._id) : null,
    remainingCount: unanswered.length,
  });
});

exports.nextSection = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status !== 'active' || session.endsAt < now) throw new HttpError(409, 'This exam session is no longer active');
  const { exam } = await loadExamAndQuestionsCached(session.examId);
  const totalSections = exam?.sections?.length || 0;
  const cur = session.currentSection || 0;
  if (cur + 1 >= totalSections) throw new HttpError(409, 'Already on the final section');
  const next = cur + 1;
  session.currentSection = next;
  if (session.sectionStartedAt?.set) session.sectionStartedAt.set(String(next), now);
  else session.sectionStartedAt = { ...(session.sectionStartedAt || {}), [String(next)]: now };
  await session.save();
  const sectionEndsAt = computeSectionDeadline(exam, session);
  res.json({ currentSection: next, sectionEndsAt, serverNow: now });
});

exports.presignMedia = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  if (session.status !== 'active') throw new HttpError(409, 'This exam session is no longer active');
  if (!mediaStorage.isS3Enabled()) return res.json({ mode: 'mongodb' });

  const { kind, mimeType } = req.body || {};
  if (!['snapshot', 'video', 'audio'].includes(kind)) throw new HttpError(400, 'Invalid media capture kind');
  const ext = kind === 'snapshot' ? 'jpg' : 'webm';
  const key = `examguard-media/${session.examId}/${session._id}/${Date.now()}-${kind}.${ext}`;
  const signed = mediaStorage.createPresignedPutUrl({ key, contentType: String(mimeType || 'application/octet-stream') });
  res.json({ mode: 's3', ...signed });
});

exports.saveMedia = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  if (session.status !== 'active') throw new HttpError(409, 'This exam session is no longer active');
  const { kind, mimeType, trigger, dataUrl, objectUrl, objectKey, storageProvider, capturedAt } = req.body || {};
  if (!['snapshot', 'video', 'audio'].includes(kind)) throw new HttpError(400, 'Invalid media capture kind');

  const provider = storageProvider === 's3' && objectUrl ? 's3' : 'mongodb';
  const raw = String(dataUrl || '');
  const urlStr = String(objectUrl || '');
  const keyStr = String(objectKey || mediaStorage.extractS3Key(urlStr) || '').slice(0, 500);
  if (provider === 'mongodb' && (!raw.startsWith('data:') || raw.length > 750000)) {
    throw new HttpError(400, 'Media payload must be a valid data URL under 750KB');
  }
  if (provider === 's3' && !/^https?:\/\//.test(urlStr)) {
    throw new HttpError(400, 'Valid S3 objectUrl is required for s3 storage');
  }
  const exam = await Exam.findById(session.examId).select('_id companyId').lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  const count = await MediaCapture.countDocuments({ sessionId: session._id });
  if (count >= 40) {
    const oldest = await MediaCapture.findOne({ sessionId: session._id }).sort({ capturedAt: 1 }).select('_id').lean();
    if (oldest) await MediaCapture.deleteOne({ _id: oldest._id });
  }

  const retentionDays = parseInt(process.env.MEDIA_RETENTION_DAYS || '90', 10);
  const captureDate = capturedAt ? new Date(capturedAt) : new Date();
  const expiresAt = Number.isFinite(retentionDays) && retentionDays > 0
    ? new Date(captureDate.getTime() + retentionDays * 86400000)
    : null;

  const doc = await MediaCapture.create({
    examId: exam._id,
    companyId: exam.companyId,
    sessionId: session._id,
    candidateId: req.user._id,
    kind,
    mimeType: String(mimeType || (kind === 'snapshot' ? 'image/jpeg' : 'video/webm')).slice(0, 80),
    trigger: String(trigger || 'periodic').slice(0, 60),
    storageProvider: provider,
    dataUrl: provider === 'mongodb' ? raw : '',
    objectKey: provider === 's3' ? keyStr : '',
    objectUrl: provider === 's3' ? urlStr.slice(0, 1000) : '',
    capturedAt: captureDate,
    expiresAt,
  });

  res.status(201).json({ ok: true, id: doc._id, kind: doc.kind, storageProvider: provider, capturedAt: doc.capturedAt });
});

exports.runCode = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status !== 'active' || session.endsAt < now) throw new HttpError(409, 'This exam session is no longer active');

  const { questionId, code, language, customInput } = req.body || {};
  const q = await Question.findOne({ _id: questionId, examId: session.examId }).select('type problem').lean();
  if (!q || q.type !== 'coding') throw new HttpError(404, 'Coding question not found in this examination');

  const lang = evaluator.SUPPORTED_LANGUAGES.includes(language) ? language : (q.problem?.languages?.[0] || 'javascript');
  const isCustomRun = typeof customInput === 'string';
  const testCases = isCustomRun
    ? [{ input: customInput.slice(0, evaluator.MAX_STDIN_BYTES), output: '' }]
    : (q.problem?.examples || []).map((ex) => ({
        input: String(ex.input ?? ''),
        output: String(ex.output ?? ''),
      }));
  if (testCases.length === 0) {
    return res.json({
      ok: false,
      customRun: false,
      language: lang,
      compileStatus: null,
      passed: 0,
      total: 0,
      results: [],
      error: 'No sample examples configured for this question — use Custom Input to run your code.',
      sandboxUnavailable: false,
    });
  }

  const out = await evaluator.runCode({
    language: lang,
    code: String(code || ''),
    testCases,
    timeLimitSeconds: q.problem?.timeLimitSeconds || 5,
  });

  res.json({
    ok: !out.sandboxUnavailable && !out.error,
    customRun: isCustomRun,
    language: lang,
    compileStatus: out.compileStatus || null,
    passed: out.passed,
    total: out.total,
    results: (out.results || []).map((r, i) => ({
      ...r,
      input: testCases[i]?.input ?? '',
    })),
    error: out.error || null,
    sandboxUnavailable: Boolean(out.sandboxUnavailable),
  });
});

exports.stream = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, sessionId: String(session._id), ts: Date.now() })}\n\n`);

  const unsub = securityBus.subscribeSession(session._id, (payload) => {
    res.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(`event: heartbeat\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsub();
  });
});

exports.submit = asyncHandler(async (req, res) => {
  const session = await loadOwnSession(req);
  const now = new Date();
  if (session.status === 'submitted') throw new HttpError(409, 'You have already submitted this examination');
  if (session.status === 'expired' || session.endsAt.getTime() + SUBMIT_GRACE_SECONDS * 1000 < now.getTime()) {
    session.status = 'expired';
    await session.save();
    throw new HttpError(409, 'The examination time is over and your saved answers were recorded');
  }
  const [exam, questions, subs] = await Promise.all([
    Exam.findById(session.examId).select('companyId resultVisibility resultsReleased negativeMarking').lean(),
    Question.find({ examId: session.examId }).sort({ order: 1 }).lean(),
    Submission.find({ sessionId: session._id }),
  ]);
  const { autoScore, pendingReview } = await finalizeSessionSubmissions(session, questions, subs, exam);
  session.status = 'submitted';
  session.submittedAt = now;
  await session.save();
  cache.del(`sess:${session._id}`);
  if (exam?.companyId) {
    await aiInvestigationService.investigateSession({ sessionId: session._id, companyId: exam.companyId }).catch(() => {});
  }
  logAuditAsync(req, 'attempt.submit', { targetType: 'exam', targetId: session.examId, meta: { autoScore, pendingReview } });
  const scoreVisible = exam?.resultVisibility === 'immediate' || exam?.resultsReleased;
  res.json({
    message: 'Examination submitted successfully',
    summary: {
      ...(scoreVisible ? { autoScore } : {}),
      pendingReview,
      questions: questions.length,
    },
  });
});

exports.myRegistrations = asyncHandler(async (req, res) => {
  const registrations = await Registration.find({ candidateId: req.user._id }).populate('examId').lean();
  const validRegs = registrations.filter((r) => r.examId);
  const examIds = validRegs.map((r) => r.examId._id);
  const sessions = examIds.length
    ? await ExamSession.find({ examId: { $in: examIds }, candidateId: req.user._id }).select('_id examId status endsAt startedAt').lean()
    : [];
  const sessByExam = new Map(sessions.map((s) => [String(s.examId), s]));
  const out = validRegs.map((reg) => {
    const s = sessByExam.get(String(reg.examId._id));
    return {
      registrationId: reg._id,
      exam: {
        id: reg.examId._id, title: reg.examId.title, jobRole: reg.examId.jobRole,
        startAt: reg.examId.startAt, endAt: reg.examId.endAt, status: reg.examId.status,
        durationMinutes: reg.examId.durationMinutes, resultVisibility: reg.examId.resultVisibility,
        resultsReleased: reg.examId.resultsReleased,
        monitoring: {
          fullscreenRequired: Boolean(reg.examId.monitoring?.fullscreenRequired),
          agentRequired: Boolean(reg.examId.monitoring?.agentRequired),
        },
      },
      session: s ? { id: s._id, status: s.status, endsAt: s.endsAt, startedAt: s.startedAt } : null,
    };
  });
  res.json({ registrations: out });
});

exports.myResult = asyncHandler(async (req, res) => {
  const exam = await Exam.findById(req.params.examId).lean();
  if (!exam) throw new HttpError(404, 'Examination not found');
  const session = await ExamSession.findOne({ examId: exam._id, candidateId: req.user._id }).lean();
  if (!session || session.status !== 'submitted') throw new HttpError(404, 'No submitted attempt found for this examination');
  const now = new Date();
  const allowed = exam.resultVisibility === 'immediate' || (exam.resultVisibility === 'after_end' && now > exam.endAt) || (exam.resultVisibility === 'manual' && exam.resultsReleased);
  if (!allowed) throw new HttpError(403, 'The company has not released results for this examination yet');
  const [questions, subs, submittedSessions] = await Promise.all([
    Question.find({ examId: exam._id }).select('text type marks').lean(),
    Submission.find({ sessionId: session._id }).select('questionId score status autoFeedback').lean(),
    ExamSession.find({ examId: exam._id, status: 'submitted' }).select('_id').lean(),
  ]);
  const qMap = new Map(questions.map((q) => [String(q._id), q]));
  let total = 0;
  const perType = {};
  const details = [];
  for (const sub of subs) {
    const q = qMap.get(String(sub.questionId));
    if (!q) continue;
    total += sub.score || 0;
    perType[q.type] = (perType[q.type] || 0) + (sub.score || 0);
    details.push({ questionText: q.text, type: q.type, marks: q.marks, score: sub.score, status: sub.status, feedback: sub.autoFeedback });
  }
  const submittedIds = submittedSessions.map((s) => s._id);
  const aggTotals = submittedIds.length
    ? await Submission.aggregate([
        { $match: { sessionId: { $in: submittedIds } } },
        { $group: { _id: '$sessionId', score: { $sum: '$score' } } },
        { $sort: { score: -1 } },
      ])
    : [];
  const rank = aggTotals.findIndex((t) => String(t._id) === String(session._id)) + 1;
  res.json({
    result: {
      totalScore: Math.round(total * 100) / 100,
      maxScore: exam.totalMarks,
      perType,
      details,
      rank: rank > 0 ? rank : null,
      completionTime: session.submittedAt,
      timeTakenMin: session.submittedAt ? Math.round((new Date(session.submittedAt) - new Date(session.startedAt)) / 60000) : null,
    },
  });
});

exports.orderQuestionsAndOptionsForSession = orderQuestionsAndOptionsForSession;
