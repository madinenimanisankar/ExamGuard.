process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Exam = require('../src/models/Exam');
const Question = require('../src/models/Question');
const Registration = require('../src/models/Registration');
const ExamSession = require('../src/models/ExamSession');
const Submission = require('../src/models/Submission');
const SecurityEvent = require('../src/models/SecurityEvent');
const SecurityAlert = require('../src/models/SecurityAlert');
const AuditLog = require('../src/models/AuditLog');
const securityEngine = require('../src/services/securityEngine');
const cache = require('../src/utils/cache');
const { signAccessToken } = require('../src/middleware/auth');

describe('Phase 2 (P1) Exam Attempts, Submissions & Security Engine Suite', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('user:');
    cache.delPrefix('exam:');
    cache.delPrefix('questions:');
    cache.delPrefix('sess:');
  });

  test('securityEngine deduplicates paired tab_hidden + window_blur, clamps to 100, and triggers alert at threshold', async () => {
    const now = new Date();
    jest.spyOn(SecurityEvent, 'insertMany').mockResolvedValue([
      { _id: 'ev1', type: 'tab_hidden', source: 'browser', occurredAt: now, meta: {} },
    ]);
    jest.spyOn(SecurityEvent, 'find').mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({
            lean: async () => [
              { _id: 'ev1', type: 'tab_hidden', source: 'browser', occurredAt: now, meta: {} },
              { _id: 'ev2', type: 'window_blur', source: 'browser', occurredAt: new Date(now.getTime() + 200), meta: {} },
            ],
          }),
        }),
      }),
    });
    jest.spyOn(SecurityAlert, 'findOne').mockResolvedValue(null);
    const updateSpy = jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});

    // Single tab switch: tab_hidden (10) + paired window_blur (deduped -> 0) = 10 (low, no alert!)
    const res1 = await securityEngine.processSecurityEvent({
      exam: { _id: 'ex1', companyId: 'c1', monitoring: {} },
      session: { _id: 's1', candidateId: 'u1', riskScore: 0, peakRiskScore: 0, alertsCount: 0 },
      type: 'tab_hidden',
      source: 'browser',
      occurredAt: now,
    });
    expect(res1.riskScore).toBe(10);
    expect(res1.level).toBe('low');
    expect(res1.alert).toBeNull();
    expect(updateSpy).toHaveBeenCalled();

    // Critical clamping (>100 raw capped at 100)
    jest.spyOn(SecurityEvent, 'find').mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({
            lean: async () => [
              { _id: 'e1', type: 'remote_desktop', source: 'simulation', occurredAt: now, meta: {} },
              { _id: 'e2', type: 'prohibited_app', source: 'simulation', occurredAt: now, meta: {} },
            ],
          }),
        }),
      }),
    });
    const alertCreateSpy = jest.spyOn(SecurityAlert, 'create').mockImplementation(async (doc) => ({ _id: 'al1', ...doc }));
    const res2 = await securityEngine.processSecurityEvent({
      exam: { _id: 'ex1', companyId: 'c1', monitoring: {} },
      session: { _id: 's1', candidateId: 'u1', riskScore: 10, peakRiskScore: 10, alertsCount: 0 },
      type: 'remote_desktop',
      source: 'simulation',
      occurredAt: now,
    });
    expect(res2.riskScore).toBe(100);
    expect(res2.level).toBe('critical');
    expect(alertCreateSpy).toHaveBeenCalled();
  });

  test('attempt start, saveAnswer, submit (MCQ eval), and duplicate submit 409', async () => {
    const candId = '507f1f77bcf86cd799439099';
    const token = signAccessToken({ _id: candId, role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: candId, email: 'c@test.com', role: 'candidate', tokenVersion: 0 }) }),
    });

    const examDoc = {
      _id: 'ex99',
      title: 'Unit Exam',
      status: 'published',
      startAt: new Date(Date.now() - 60000),
      endAt: new Date(Date.now() + 3600000),
      durationMinutes: 30,
      sections: [],
      monitoring: { fullscreenRequired: false, agentRequired: true },
      resultVisibility: 'immediate',
      resultsReleased: false,
    };
    const qDoc = {
      _id: 'q99',
      examId: 'ex99',
      type: 'mcq',
      text: '2+2?',
      marks: 5,
      negativeMarks: 1,
      options: ['3', '4'],
      correctIndex: 1,
      order: 0,
    };

    jest.spyOn(Exam, 'findById').mockReturnValue({ lean: async () => examDoc, select: () => ({ lean: async () => examDoc }) });
    jest.spyOn(Question, 'find').mockReturnValue({ sort: () => ({ lean: async () => [qDoc] }) });
    jest.spyOn(Registration, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ _id: 'reg99' }) }) });
    jest.spyOn(ExamSession, 'findOne').mockResolvedValue(null);
    jest.spyOn(ExamSession, 'create').mockResolvedValue({
      _id: 'sess99',
      examId: 'ex99',
      candidateId: candId,
      startedAt: new Date(),
      endsAt: new Date(Date.now() + 1800000),
      status: 'active',
    });
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    // Start exam: verify correctIndex is stripped and agentPairingToken is issued
    const startRes = await request(app).post('/api/attempts/ex99/start').set('Authorization', `Bearer ${token}`);
    expect(startRes.status).toBe(200);
    expect(startRes.body.questions[0].correctIndex).toBeUndefined();
    expect(startRes.body.agentPairingToken).toBeTruthy();

    // Save answer is blocked with 403 while companion agent is not connected
    const activeSession = {
      _id: 'sess99',
      examId: 'ex99',
      candidateId: candId,
      status: 'active',
      agentStatus: 'not_connected',
      agentLastSeenAt: null,
      endsAt: new Date(Date.now() + 1800000),
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(activeSession);
    jest.spyOn(Question, 'findOne').mockReturnValue({ select: () => ({ lean: async () => qDoc }) });
    jest.spyOn(Submission, 'findOneAndUpdate').mockResolvedValue({});
    jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});

    const blockedSave = await request(app)
      .put('/api/attempts/session/sess99/answers')
      .set('Authorization', `Bearer ${token}`)
      .send({ questionId: 'q99', answer: { selected: 1 } });
    expect(blockedSave.status).toBe(403);

    // Once companion agent is active, saveAnswer succeeds
    activeSession.agentStatus = 'active';
    activeSession.agentLastSeenAt = new Date();

    const saveRes = await request(app)
      .put('/api/attempts/session/sess99/answers')
      .set('Authorization', `Bearer ${token}`)
      .send({ questionId: 'q99', answer: { selected: 1 } });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.saved).toBe(true);

    // Submit
    jest.spyOn(Submission, 'find').mockResolvedValue([
      { _id: 'sub99', questionId: 'q99', answer: { selected: 1 }, save: jest.fn().mockResolvedValue(true) },
    ]);
    const subRes = await request(app).post('/api/attempts/session/sess99/submit').set('Authorization', `Bearer ${token}`).send({});
    expect(subRes.status).toBe(200);
    expect(subRes.body.summary.autoScore).toBe(5);

    // Duplicate submit returns 409
    activeSession.status = 'submitted';
    const dupRes = await request(app).post('/api/attempts/session/sess99/submit').set('Authorization', `Bearer ${token}`).send({});
    expect(dupRes.status).toBe(409);
  });
});
