process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const { createApp } = require('../server');
const Exam = require('../src/models/Exam');
const ExamSession = require('../src/models/ExamSession');
const RemoteAccessDetection = require('../src/models/RemoteAccessDetection');
const User = require('../src/models/User');
const AuditLog = require('../src/models/AuditLog');
const eventQueue = require('../src/services/eventQueue');
const remoteRisk = require('../src/services/remoteAssistanceRiskEngine');
const cache = require('../src/utils/cache');
const { signAccessToken, signAgentToken } = require('../src/middleware/auth');

describe('Phase 6-11 Remote Assistance Detection, Risk Engine, Replay Protection & Admin API', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('agent:');
    cache.delPrefix('user:');
    cache.delPrefix('exam:');
  });

  test('remoteAssistanceRiskEngine distinguishes installed vs running vs confirmed session and never treats face absence alone as remote assistance', () => {
    const empty = remoteRisk.computeRemoteAssistanceScore({});
    expect(empty.score).toBe(0);
    expect(empty.level).toBe('low');

    const installedOnly = remoteRisk.computeRemoteAssistanceScore({
      findings: [{ appId: 'anydesk', sessionStage: 'installed', check: 'os_process' }],
    });
    expect(installedOnly.score).toBe(0);
    expect(installedOnly.level).toBe('low');

    const faceAlone = remoteRisk.computeRemoteAssistanceScore({
      findings: [],
      corroboratingEvents: [{ type: 'face_missing' }, { type: 'tab_hidden' }],
    });
    expect(faceAlone.score).toBe(0);
    expect(faceAlone.level).toBe('low');

    const interruptionAlone = remoteRisk.computeRemoteAssistanceScore({
      monitoringInterruptions: 1,
    });
    expect(interruptionAlone.score).toBe(0);
    expect(interruptionAlone.monitoringIntegrityIssue).toBe(true);
    expect(interruptionAlone.level).toBe('low');

    const runningOnly = remoteRisk.computeRemoteAssistanceScore({
      findings: [{ appId: 'parsec', processName: 'parsecd.exe', check: 'os_process' }],
    });
    expect(runningOnly.score).toBe(15);
    expect(runningOnly.level).toBe('low');

    const sitePlusRunning = remoteRisk.computeRemoteAssistanceScore({
      findings: [
        { appId: 'chrome_remote_desktop', check: 'browser_extension_domain' },
        { appId: 'anydesk', check: 'os_process' },
      ],
    });
    expect(sitePlusRunning.score).toBe(35);
    expect(sitePlusRunning.level).toBe('moderate');

    const confirmedAndRenamed = remoteRisk.computeRemoteAssistanceScore({
      findings: [
        { appId: 'tightvnc', processName: 'microsoft.exe [renamed tvnserver.exe]', check: 'pe_metadata_masquerade' },
        { appId: 'tightvnc', check: 'network_port', state: 'ESTABLISHED' },
        { appId: 'windows_rdp', check: 'win32_session', confirmedSession: true },
      ],
      sessionAssessments: [{ appId: 'windows_rdp', confirmed: true, sessionStage: 'session_confirmed' }],
      corroboratingEvents: [{ type: 'tab_hidden' }],
    });
    expect(confirmedAndRenamed.score).toBe(100);
    expect(confirmedAndRenamed.level).toBe('critical');
    expect(confirmedAndRenamed.confidence).toBeGreaterThanOrEqual(0.95);
    expect(confirmedAndRenamed.explanation).toMatch(/Human review required/);
  });

  test('GET /api/agent/config and POST /api/agent/security-events enforce replay/duplicate protection', async () => {
    const userDoc = { _id: 'cand-ra-1', email: 'cand@ra.test', role: 'candidate', tokenVersion: 0 };
    const sessionDoc = {
      _id: 'sess-ra-1',
      examId: 'exam-ra-1',
      candidateId: 'cand-ra-1',
      status: 'active',
      endsAt: new Date(Date.now() + 1800000),
      agentInstanceId: 'inst-abc',
      agentSequenceLast: 4,
      seenEventIds: ['inst-abc:4:already'],
    };
    const examDoc = {
      _id: 'exam-ra-1',
      companyId: 'comp-ra-1',
      monitoring: { agentRequired: true, prohibitedList: ['parsec'], managedMode: { enabled: true, approvedApps: [] } },
    };

    const agentToken = signAgentToken(userDoc, sessionDoc);
    jest.spyOn(User, 'findById').mockReturnValue({ select: () => ({ lean: async () => userDoc }) });
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(sessionDoc);
    jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});
    jest.spyOn(Exam, 'findById').mockReturnValue({
      select: () => ({ lean: async () => examDoc }),
      lean: async () => examDoc,
    });
    const enqueueSpy = jest.spyOn(eventQueue, 'enqueue').mockResolvedValue({ queued: 1 });

    const cfgRes = await request(app)
      .get('/api/agent/config')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.managedPolicy.enabled).toBe(true);
    expect(cfgRes.body.registryVersion).toBeTruthy();

    // Duplicate eventId ignored idempotently
    const dupRes = await request(app)
      .post('/api/agent/security-events')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        eventId: 'inst-abc:4:already',
        instanceId: 'inst-abc',
        seq: 4,
        findings: [{ type: 'remote_desktop', processName: 'AnyDesk.exe' }],
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.duplicate).toBe(true);
    expect(enqueueSpy).not.toHaveBeenCalled();

    // Replayed sequence number (seq <= 4 on same instanceId) rejected cleanly
    const replayRes = await request(app)
      .post('/api/agent/security-events')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        eventId: 'inst-abc:3:old',
        instanceId: 'inst-abc',
        seq: 3,
        findings: [{ type: 'remote_desktop', processName: 'AnyDesk.exe' }],
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.replayed).toBe(true);

    // Fresh sequence number accepted
    const okRes = await request(app)
      .post('/api/agent/security-events')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        eventId: 'inst-abc:5:new',
        instanceId: 'inst-abc',
        seq: 5,
        findings: [{ type: 'remote_desktop', appId: 'quick_assist', application: 'Microsoft Quick Assist', processName: 'quickassist.exe', check: 'os_process' }],
      });
    expect(okRes.status).toBe(202);
    expect(okRes.body.accepted).toBe(1);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
  });

  test('Remote Access Admin/HR endpoints enforce RBAC, block candidates (403), and append immutable review history', async () => {
    const candToken = signAccessToken({ _id: 'cand1', role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'cand1', email: 'c@test.com', role: 'candidate', tokenVersion: 0 }) }),
    });
    const forbidden = await request(app)
      .get('/api/admin/security/remote-access')
      .set('Authorization', `Bearer ${candToken}`);
    expect(forbidden.status).toBe(403);

    const hrToken = signAccessToken({ _id: 'hr1', role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'hr1', email: 'hr@comp.com', role: 'hr', companyId: 'comp-1', tokenVersion: 0 }) }),
    });

    const incidentMock = {
      _id: 'inc-1',
      companyId: 'comp-1',
      application: 'Parsec',
      processName: 'microsoft.exe [renamed parsecd.exe]',
      riskScore: 85,
      riskLevel: 'critical',
      review: { status: 'new', history: [] },
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(RemoteAccessDetection, 'findOne').mockResolvedValue(incidentMock);
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const revRes = await request(app)
      .patch('/api/admin/security/remote-access/inc-1/review')
      .set('Authorization', `Bearer ${hrToken}`)
      .send({ status: 'escalated', note: 'Confirmed renamed parsecd binary in session' });
    expect(revRes.status).toBe(200);
    expect(incidentMock.review.status).toBe('escalated');
    expect(incidentMock.review.history).toHaveLength(1);
    expect(incidentMock.review.history[0].byEmail).toBe('hr@comp.com');
  });

  test('proctor can extend active or reopen interrupted sessions via /api/security/sessions/:id/extend', async () => {
    const hrToken = signAccessToken({ _id: 'hr1', role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'hr1', email: 'hr@comp.com', role: 'hr', companyId: 'comp-1', tokenVersion: 0 }) }),
    });
    const sessionDoc = {
      _id: 'sess-ext-1',
      examId: 'exam-ext-1',
      status: 'expired',
      endsAt: new Date(Date.now() - 60000),
      submittedAt: null,
      riskScore: 10,
      peakRiskScore: 10,
      alertsCount: 0,
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(sessionDoc);
    jest.spyOn(Exam, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'exam-ext-1', companyId: 'comp-1', title: 'Campus Exam' }) }),
    });
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const res = await request(app)
      .post('/api/security/sessions/sess-ext-1/extend')
      .set('Authorization', `Bearer ${hrToken}`)
      .send({ extraMinutes: 15, reopen: true, reason: 'Campus power outage' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
    expect(res.body.extraMinutes).toBe(15);
    expect(sessionDoc.status).toBe('active');
    expect(sessionDoc.endsAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60000);
  });

  test('shuffles questions deterministically within sections and preserves original option indices', () => {
    const { orderQuestionsAndOptionsForSession } = require('../src/controllers/attemptController');
    const qs = [
      { id: 'q1', section: 0, type: 'mcq', options: ['A', 'B', 'C', 'D'] },
      { id: 'q2', section: 0, type: 'mcq', options: ['1', '2', '3', '4'] },
      { id: 'q3', section: 0, type: 'descriptive' },
      { id: 'q4', section: 1, type: 'mcq', options: ['X', 'Y', 'Z'] },
    ];
    const runA = orderQuestionsAndOptionsForSession(qs, 'sess-100');
    const runA2 = orderQuestionsAndOptionsForSession(qs, 'sess-100');
    expect(runA.map((x) => x.id)).toEqual(runA2.map((x) => x.id));
    expect(runA[3].section).toBe(1);
    expect(runA[3].id).toBe('q4');
    const mcq = runA.find((x) => x.id === 'q1');
    expect([...mcq.optionOrder].sort()).toEqual([0, 1, 2, 3]);
    expect(mcq.options).toEqual(['A', 'B', 'C', 'D']);
  });
});
