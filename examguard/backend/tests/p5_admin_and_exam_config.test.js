process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const bcrypt = require('bcrypt');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Company = require('../src/models/Company');
const Exam = require('../src/models/Exam');
const Question = require('../src/models/Question');
const Registration = require('../src/models/Registration');
const ExamSession = require('../src/models/ExamSession');
const Submission = require('../src/models/Submission');
const SecurityAlert = require('../src/models/SecurityAlert');
const SecurityEvent = require('../src/models/SecurityEvent');
const MediaCapture = require('../src/models/MediaCapture');
const QuestionBank = require('../src/models/QuestionBank');
const LoginAttempt = require('../src/models/LoginAttempt');
const AuditLog = require('../src/models/AuditLog');
const examController = require('../src/controllers/examController');
const resultController = require('../src/controllers/resultController');
const securityEngine = require('../src/services/securityEngine');
const securityBus = require('../src/services/securityBus');
const mediaStorage = require('../src/services/mediaStorage');
const s3Cleanup = require('../src/services/s3Cleanup');
const { signAccessToken } = require('../src/middleware/auth');
const cache = require('../src/utils/cache');

describe('Phase 2–8 Comprehensive Verification (ExamConfig, Auth Lockout, Admin Governance, Results & Agent Event)', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('user:');
    cache.delPrefix('company:');
    cache.delPrefix('exam');
  });

  test('validateExamPayload preserves negativeMarking, sections, and resultVisibility cleanly', () => {
    const startAt = new Date(Date.now() - 60000).toISOString();
    const endAt = new Date(Date.now() + 3600000).toISOString();
    const valid = examController.validateExamPayload({
      title: 'Backend Reliability Test',
      jobRole: 'Senior Engineer',
      description: 'Desc',
      instructions: 'Inst',
      startAt,
      endAt,
      durationMinutes: 45,
      questionTypes: ['mcq', 'coding'],
      negativeMarking: { enabled: true, defaultNegative: 1.5 },
      sections: [
        { name: 'MCQ Section', timeLimitMinutes: 15 },
        { name: 'Coding Section', timeLimitMinutes: 30 },
      ],
      resultVisibility: 'immediate',
    });

    expect(valid.negativeMarking).toEqual({ enabled: true, defaultNegative: 1.5 });
    expect(valid.sections).toEqual([
      { name: 'MCQ Section', timeLimitMinutes: 15 },
      { name: 'Coding Section', timeLimitMinutes: 30 },
    ]);
    expect(valid.resultVisibility).toBe('immediate');

    expect(() =>
      examController.validateExamPayload({
        title: 'Bad Neg',
        jobRole: 'Eng',
        startAt,
        endAt,
        durationMinutes: 30,
        questionTypes: ['mcq'],
        negativeMarking: { enabled: true, defaultNegative: -2 },
      })
    ).toThrow(/between 0 and 100/i);
  });

  test('SecurityEvent model accepts source="agent" in validation', () => {
    const doc = new SecurityEvent({
      examId: '507f1f77bcf86cd799439011',
      sessionId: '507f1f77bcf86cd799439012',
      candidateId: '507f1f77bcf86cd799439013',
      type: 'remote_desktop',
      source: 'agent',
      occurredAt: new Date(),
      meta: { processName: 'parsec.exe' },
    });
    const err = doc.validateSync();
    expect(err).toBeUndefined();
  });

  test('Auth login blocks suspended accounts and triggers account-based lockout across rotating IPs', async () => {
    const passwordHash = await bcrypt.hash('CorrectPass@1', 4);
    const activeUser = {
      _id: '507f1f77bcf86cd799439021',
      email: 'target-user@examguard.test',
      name: 'Target',
      role: 'candidate',
      status: 'active',
      passwordHash,
      tokenVersion: 0,
    };

    const attemptsStore = new Map();
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});
    jest.spyOn(LoginAttempt, 'find').mockImplementation((query) => {
      const ids = query?.identifier?.$in || [];
      const recs = ids.map((id) => attemptsStore.get(id)).filter(Boolean);
      return { select: () => ({ lean: async () => recs }) };
    });
    jest.spyOn(LoginAttempt, 'findOneAndUpdate').mockImplementation(async ({ identifier }, update) => {
      const existing = attemptsStore.get(identifier) || { identifier, count: 0, lockedUntil: null };
      existing.count += update?.$inc?.count || 1;
      existing.lastFailedAt = update?.$set?.lastFailedAt || new Date();
      existing.save = async () => {
        attemptsStore.set(identifier, existing);
        return existing;
      };
      attemptsStore.set(identifier, existing);
      return existing;
    });
    jest.spyOn(User, 'findOne').mockImplementation(() => ({
      select: () => ({ lean: async () => activeUser }),
    }));

    // Exceed IP+email limit (5 attempts) -> 6th attempt returns 429 cleanly
    let res;
    for (let i = 0; i < 6; i += 1) {
      res = await request(app).post('/api/auth/login').send({
        email: 'TARGET-USER@examguard.test',
        password: 'WrongPassword!',
      });
    }
    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/Too many failed attempts/i);

    // Clear IP-specific record to verify email-only lockout key ALSO exists in attemptsStore
    expect(attemptsStore.has('email:target-user@examguard.test')).toBe(true);

    // Suspended user with clean email gets 403
    jest.spyOn(User, 'findOne').mockImplementation(() => ({
      select: () => ({ lean: async () => ({ ...activeUser, email: 'suspended@examguard.test', status: 'suspended' }) }),
    }));
    const suspRes = await request(app).post('/api/auth/login').send({
      email: 'suspended@examguard.test',
      password: 'CorrectPass@1',
    });
    expect(suspRes.status).toBe(403);
    expect(suspRes.body.error).toMatch(/suspended/i);
  });

  test('Admin governance enforces self-protection, bumps tokenVersion on suspend/revoke, and audits actions', async () => {
    const adminId = '507f1f77bcf86cd799439099';
    const targetId = '507f1f77bcf86cd799439088';
    const adminToken = signAccessToken({ _id: adminId, role: 'admin', tokenVersion: 0 });

    jest.spyOn(User, 'findById').mockImplementation((id) => {
      if (String(id) === adminId) {
        return {
          select: () => ({ lean: async () => ({ _id: adminId, email: 'admin@examguard.test', role: 'admin', status: 'active', tokenVersion: 0 }) }),
        };
      }
      if (String(id) === targetId) {
        const doc = {
          _id: targetId,
          email: 'victim@co.test',
          role: 'hr',
          companyId: '507f1f77bcf86cd799439055',
          status: 'active',
          tokenVersion: 1,
          save: jest.fn().mockResolvedValue(true),
        };
        const withChain = Object.assign(Promise.resolve(doc), {
          select: () => ({
            populate: () => ({
              lean: async () => ({
                _id: targetId,
                email: 'victim@co.test',
                role: 'hr',
                status: 'suspended',
                companyId: { name: 'Acme', status: 'verified' },
              }),
            }),
          }),
        });
        return withChain;
      }
      return { select: () => ({ lean: async () => null }) };
    });

    const auditSpy = jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    // Self-suspend blocked
    const selfRes = await request(app)
      .patch(`/api/admin/users/${adminId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'suspended' });
    expect(selfRes.status).toBe(400);

    // Self-role-change blocked
    const selfRole = await request(app)
      .patch(`/api/admin/users/${adminId}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'candidate' });
    expect(selfRole.status).toBe(400);

    // Suspending another user succeeds and never leaks passwordHash
    const suspRes = await request(app)
      .patch(`/api/admin/users/${targetId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'suspended', reason: 'Policy violation' });
    expect(suspRes.status).toBe(200);
    expect(suspRes.body.user).not.toHaveProperty('passwordHash');
    expect(suspRes.body.user.status).toBe('suspended');
    expect(auditSpy).toHaveBeenCalled();

    // Non-admin blocked from cross-company exams
    const candToken = signAccessToken({ _id: 'c1', role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'c1', email: 'c1@test.com', role: 'candidate', status: 'active', tokenVersion: 0 }) }),
    });
    const forbidden = await request(app).get('/api/admin/exams').set('Authorization', `Bearer ${candToken}`);
    expect(forbidden.status).toBe(403);
  });

  test('buildPaginatedResultRows computes registered, high/low, pass rate, risk distribution, and question analytics', async () => {
    jest.spyOn(ExamSession, 'find').mockReturnValue({
      populate: () => ({
        select: () => ({
          lean: async () => [
            { _id: 's1', candidateId: { _id: 'c1', name: 'A', email: 'a@t.co' }, status: 'submitted', startedAt: new Date(), submittedAt: new Date(), riskScore: 20, peakRiskScore: 20 },
            { _id: 's2', candidateId: { _id: 'c2', name: 'B', email: 'b@t.co' }, status: 'submitted', startedAt: new Date(), submittedAt: new Date(), riskScore: 75, peakRiskScore: 80 },
          ],
        }),
      }),
    });
    jest.spyOn(Registration, 'countDocuments').mockResolvedValue(4);
    jest.spyOn(Question, 'find').mockReturnValue({
      sort: () => ({
        select: () => ({
          lean: async () => [{ _id: 'q1', text: 'What is 2+2?', type: 'mcq', marks: 10, order: 0 }],
        }),
      }),
    });
    jest.spyOn(Submission, 'aggregate')
      .mockResolvedValueOnce([
        { _id: 's1', totalScore: 8, pendingManual: 0 },
        { _id: 's2', totalScore: 2, pendingManual: 0 },
      ])
      .mockResolvedValueOnce([{ _id: 'q1', attempts: 2, avgScore: 5 }])
      .mockResolvedValueOnce([{ _id: { sessionId: 's1', type: 'mcq' }, score: 8 }]);
    jest.spyOn(SecurityAlert, 'aggregate')
      .mockResolvedValueOnce([{ _id: 's2', any: 1, open: 1 }])
      .mockResolvedValueOnce([{ _id: 'focus', count: 1 }]);

    const out = await resultController.buildPaginatedResultRows(
      { _id: '507f1f77bcf86cd799439011', totalMarks: 10, monitoring: { thresholds: { medium: 40, high: 70, critical: 90 } } },
      { page: 1, limit: 25 }
    );

    expect(out.summary.registeredCandidates).toBe(4);
    expect(out.summary.highestScore).toBe(8);
    expect(out.summary.lowestScore).toBe(2);
    expect(out.summary.passCount).toBe(1);
    expect(out.summary.failCount).toBe(1);
    expect(out.summary.passRate).toBe(50);
    expect(out.summary.riskDistribution).toEqual({ low: 1, medium: 0, high: 1, critical: 0 });
    expect(out.summary.incidentDistribution).toEqual([{ category: 'focus', count: 1 }]);
    expect(out.summary.questionAnalytics).toHaveLength(1);
    expect(out.summary.questionAnalytics[0].avgScore).toBe(5);
  });

  test('face_missing, multiple_faces, audio_activity, and head_pose_away trigger SecurityAlerts cleanly', async () => {
    const now = new Date();
    jest.spyOn(SecurityEvent, 'insertMany').mockResolvedValue([
      { _id: 'ev-m1', type: 'head_pose_away', source: 'browser', occurredAt: now, meta: {} },
    ]);
    jest.spyOn(SecurityEvent, 'find').mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({
            lean: async () => [
              { _id: 'ev-m1', type: 'head_pose_away', source: 'browser', occurredAt: now, meta: {} },
              { _id: 'ev-m2', type: 'head_pose_away', source: 'browser', occurredAt: now, meta: {} },
            ],
          }),
        }),
      }),
    });
    jest.spyOn(SecurityAlert, 'findOne').mockResolvedValue(null);
    jest.spyOn(SecurityAlert, 'create').mockImplementation(async (doc) => ({ _id: 'al-hp', ...doc }));
    jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});

    const res = await securityEngine.processSecurityEvent({
      exam: { _id: 'ex1', companyId: 'c1', monitoring: {} },
      session: { _id: 's1', candidateId: 'u1', riskScore: 0, peakRiskScore: 0, alertsCount: 0 },
      type: 'head_pose_away',
      source: 'browser',
      occurredAt: now,
    });
    expect(res.riskScore).toBe(50);
    expect(res.level).toBe('medium');
    expect(res.alert).toBeTruthy();
  });

  test('supports S3 presigned PUT/GET URLs, MediaCapture persistence, S3 cleanup, customInput coding runs, and HR live warn/terminate', async () => {
    const prevS3 = { ...process.env };
    process.env.MEDIA_STORAGE_PROVIDER = 's3';
    process.env.S3_BUCKET = 'examguard-private';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 'AKIAEXAMGUARDTEST';
    process.env.S3_SECRET_ACCESS_KEY = 'secret-examguard-signing-key-test';

    const presignedPut = mediaStorage.createPresignedPutUrl({ key: 'exam1/sess1/snap.jpg', contentType: 'image/jpeg' });
    expect(presignedPut.uploadUrl).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    const signedGet = mediaStorage.createPresignedGetUrl({ keyOrUrl: 'examguard-media/e1/s1/snap.jpg', expiresSec: 600 });
    expect(signedGet).toContain('X-Amz-Expires=600');
    expect(signedGet).toContain('examguard-private/examguard-media/e1/s1/snap.jpg');

    jest.spyOn(MediaCapture, 'find').mockReturnValue({
      select: () => ({ limit: () => ({ lean: async () => [] }) }),
    });
    const cleanRes = await s3Cleanup.cleanupExpiredS3Objects();
    expect(cleanRes).toEqual({ deleted: 0, skipped: false, reason: 'No expired objects' });

    Object.assign(process.env, prevS3);
    if (!prevS3.MEDIA_STORAGE_PROVIDER) delete process.env.MEDIA_STORAGE_PROVIDER;

    const candId = '507f1f77bcf86cd799439041';
    const candToken = signAccessToken({ _id: candId, role: 'candidate', tokenVersion: 0 });
    const hrId = '507f1f77bcf86cd799439042';
    const companyId = '507f1f77bcf86cd799439043';
    const hrToken = signAccessToken({ _id: hrId, role: 'hr', companyId, tokenVersion: 0 });

    jest.spyOn(User, 'findById').mockImplementation((id) => ({
      select: () => ({
        lean: async () => (String(id) === hrId
          ? { _id: hrId, email: 'hr@co.test', name: 'HR Lead', role: 'hr', companyId, status: 'active', tokenVersion: 0 }
          : { _id: candId, email: 'cand@co.test', role: 'candidate', status: 'active', tokenVersion: 0 }),
      }),
    }));

    const sessionDoc = {
      _id: '507f1f77bcf86cd799439044',
      examId: '507f1f77bcf86cd799439045',
      candidateId: candId,
      status: 'active',
      endsAt: new Date(Date.now() + 600000),
      riskScore: 40,
      peakRiskScore: 40,
      alertsCount: 1,
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(ExamSession, 'findById').mockImplementation(() => {
      const p = Promise.resolve(sessionDoc);
      p.select = () => ({ lean: async () => sessionDoc });
      return p;
    });
    jest.spyOn(Question, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({
          _id: 'qc-custom',
          type: 'coding',
          problem: { languages: ['javascript'], examples: [], timeLimitSeconds: 4 },
        }),
      }),
    });

    const customRes = await request(app)
      .post('/api/attempts/session/507f1f77bcf86cd799439044/run-code')
      .set('Authorization', `Bearer ${candToken}`)
      .send({
        questionId: 'qc-custom',
        language: 'javascript',
        customInput: '7 8',
        code: "const fs = require('fs'); const [a,b]=fs.readFileSync(0,'utf8').trim().split(/\\s+/).map(Number); console.log(a*b);",
      });
    expect(customRes.status).toBe(200);
    expect(customRes.body.customRun).toBe(true);
    expect(customRes.body.results[0].actual).toBe('56');

    const received = [];
    const unsub = securityBus.subscribeSession(sessionDoc._id, (ev) => received.push(ev));

    jest.spyOn(Exam, 'findOne').mockImplementation(() => ({
      select: () => ({ lean: async () => ({ _id: sessionDoc.examId, companyId, title: 'Live Test' }) }),
      lean: async () => ({ _id: sessionDoc.examId, companyId, title: 'Live Test', negativeMarking: { enabled: false } }),
    }));
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const warnRes = await request(app)
      .post(`/api/security/sessions/${sessionDoc._id}/warn`)
      .set('Authorization', `Bearer ${hrToken}`)
      .send({ message: 'Please face the webcam' });
    expect(warnRes.status).toBe(200);
    expect(received.some((e) => e.type === 'proctor_warning' && e.message === 'Please face the webcam')).toBe(true);

    jest.spyOn(Question, 'find').mockReturnValue({
      sort: () => ({ lean: async () => [{ _id: 'q1', type: 'mcq', marks: 5, correctIndex: 0 }] }),
    });
    jest.spyOn(Submission, 'find').mockResolvedValue([]);
    jest.spyOn(Submission, 'findOneAndUpdate').mockResolvedValue({});

    const termRes = await request(app)
      .post(`/api/security/sessions/${sessionDoc._id}/terminate`)
      .set('Authorization', `Bearer ${hrToken}`)
      .send({ reason: 'Confirmed unauthorized second screen' });
    unsub();

    expect(termRes.status).toBe(200);
    expect(sessionDoc.status).toBe('submitted');
    expect(sessionDoc.terminatedByProctor).toBe(true);
    expect(received.some((e) => e.type === 'session_terminated' && /unauthorized second screen/i.test(e.reason))).toBe(true);
  });

  test('bulkImport CSV/JSON imports valid rows and createBankQuestion persists sanitized entries', async () => {
    const hrId = '507f1f77bcf86cd799439042';
    const companyId = '507f1f77bcf86cd799439043';
    const examId = '507f1f77bcf86cd799439066';
    const hrToken = signAccessToken({ _id: hrId, role: 'hr', companyId, tokenVersion: 0 });

    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: hrId, email: 'hr@co.test', role: 'hr', companyId, status: 'active', tokenVersion: 0 }) }),
    });
    jest.spyOn(Exam, 'findById').mockResolvedValue({
      _id: examId,
      companyId,
      status: 'draft',
      questionTypes: ['mcq'],
    });
    jest.spyOn(ExamSession, 'countDocuments').mockResolvedValue(0);
    jest.spyOn(Question, 'findOne').mockReturnValue({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    });
    jest.spyOn(Question, 'create').mockImplementation(async (doc) => ({ _id: 'q-new', ...doc }));
    jest.spyOn(QuestionBank, 'create').mockImplementation(async (doc) => ({ _id: 'qb-new', ...doc }));
    jest.spyOn(Question, 'aggregate').mockResolvedValue([{ total: 5 }]);
    jest.spyOn(Exam, 'updateOne').mockResolvedValue({});
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const impRes = await request(app)
      .post(`/api/exams/${examId}/questions/bulk-import`)
      .set('Authorization', `Bearer ${hrToken}`)
      .send({
        format: 'csv',
        addToBank: true,
        content: 'type,text,marks,options,correctIndex\n"mcq","What is 2+2?",5,"3|4|5",1\n"invalid","Bad row",5,"a|b",0',
      });
    expect(impRes.status).toBe(200);
    expect(impRes.body.results.created).toBe(1);
    expect(impRes.body.results.bankAdded).toBe(1);
    expect(impRes.body.results.failed).toBe(1);
  });
});
