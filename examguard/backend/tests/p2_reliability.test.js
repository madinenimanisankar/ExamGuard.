process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const { createApp } = require('../server');
const Exam = require('../src/models/Exam');
const ExamSession = require('../src/models/ExamSession');
const Question = require('../src/models/Question');
const Registration = require('../src/models/Registration');
const Submission = require('../src/models/Submission');
const SecurityAlert = require('../src/models/SecurityAlert');
const User = require('../src/models/User');
const AuditLog = require('../src/models/AuditLog');
const resultController = require('../src/controllers/resultController');
const sessionSweeper = require('../src/services/sessionSweeper');
const { signAccessToken } = require('../src/middleware/auth');
const cache = require('../src/utils/cache');

describe('Phase 3 (P2) Result Pagination, Auto-Expiration Sweeper & Ready Endpoint', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('user:');
  });

  test('GET /api/ready exposes minimal status only; /api/admin/system-health requires admin', async () => {
    const readyRes = await request(app).get('/api/ready');
    expect([200, 503]).toContain(readyRes.status);
    expect(readyRes.body).not.toHaveProperty('queue');
    expect(readyRes.body).not.toHaveProperty('sseSubscribers');
    expect(readyRes.body).not.toHaveProperty('redis');

    const hrToken = signAccessToken({ _id: 'u-hr', role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'u-hr', email: 'hr@x.com', role: 'hr', tokenVersion: 0 }) }),
    });
    const forbidden = await request(app).get('/api/admin/system-health').set('Authorization', `Bearer ${hrToken}`);
    expect(forbidden.status).toBe(403);

    const adminToken = signAccessToken({ _id: 'u-adm', role: 'admin', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'u-adm', email: 'adm@x.com', role: 'admin', tokenVersion: 0 }) }),
    });
    const adminRes = await request(app).get('/api/admin/system-health').set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toHaveProperty('queue');
    expect(adminRes.body).toHaveProperty('sseSubscribers');
    expect(adminRes.body).toHaveProperty('memoryMB');
  });

  test('buildPaginatedResultRows handles 10,000 synthetic submission aggregates with server-side pagination', async () => {
    const sessionCount = 500; // 500 sessions x 20 questions = 10,000 synthetic submissions represented in DB aggregate
    const syntheticSessions = Array.from({ length: sessionCount }, (_, i) => ({
      _id: `sess-${i}`,
      candidateId: { _id: `cand-${i}`, name: `Student ${i}`, email: `s${i}@test.edu` },
      status: 'submitted',
      startedAt: new Date(Date.now() - 1200000),
      submittedAt: new Date(),
      riskScore: i % 100,
      peakRiskScore: i % 100,
      alertsCount: i % 3,
    }));
    const syntheticAgg = syntheticSessions.map((s, i) => ({
      _id: s._id,
      totalScore: (sessionCount - i) % 50,
      pendingManual: i % 2,
    }));

    jest.spyOn(ExamSession, 'find').mockReturnValue({
      populate: () => ({
        select: () => ({
          lean: async () => syntheticSessions,
        }),
      }),
    });
    jest.spyOn(Registration, 'countDocuments').mockResolvedValue(sessionCount);
    jest.spyOn(Question, 'find').mockReturnValue({
      sort: () => ({
        select: () => ({
          lean: async () => [{ _id: 'q1', text: 'Sample', type: 'mcq', marks: 10, order: 0 }],
        }),
      }),
    });
    jest.spyOn(Submission, 'aggregate')
      .mockResolvedValueOnce(syntheticAgg)
      .mockResolvedValueOnce([{ _id: 'q1', attempts: 500, avgScore: 8 }])
      .mockResolvedValueOnce([{ _id: { sessionId: 'sess-0', type: 'mcq' }, score: 10 }]);
    jest.spyOn(SecurityAlert, 'aggregate')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const out = await resultController.buildPaginatedResultRows(
      { _id: 'exam10k', totalMarks: 50 },
      { page: 2, limit: 25, search: '' }
    );
    expect(out.rows).toHaveLength(25);
    expect(out.summary.totalSessions).toBe(500);
    expect(out.pagination.totalPages).toBe(20);
    expect(out.rows[0].rank).toBeGreaterThanOrEqual(1);
  });

  test('sessionSweeper atomically finalizes abandoned expired active sessions and avoids duplicate processing', async () => {
    jest.spyOn(ExamSession, 'find').mockReturnValue({
      select: () => ({
        limit: () => ({
          lean: async () => [{ _id: 'exp-sess-1' }, { _id: 'exp-sess-2' }],
        }),
      }),
    });
    // First session claimed; second already claimed by another worker (null)
    jest.spyOn(ExamSession, 'findOneAndUpdate')
      .mockResolvedValueOnce({
        _id: 'exp-sess-1',
        examId: 'ex1',
        candidateId: 'cand1',
        endsAt: new Date(Date.now() - 120000),
        submittedAt: null,
      })
      .mockResolvedValueOnce(null);

    jest.spyOn(Exam, 'findById').mockReturnValue({
      select: () => ({
        lean: async () => ({ _id: 'ex1', negativeMarking: { enabled: false, defaultNegative: 0 } }),
      }),
    });
    jest.spyOn(Question, 'find').mockReturnValue({
      sort: () => ({
        lean: async () => [{ _id: 'q1', type: 'mcq', marks: 5, negativeMarks: 0, correctIndex: 1 }],
      }),
    });
    jest.spyOn(Submission, 'find').mockReturnValue({
      lean: async () => [{ questionId: 'q1', answer: { selected: 1 } }],
    });
    const upsertSpy = jest.spyOn(Submission, 'findOneAndUpdate').mockResolvedValue({});
    const updateSessSpy = jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const res = await sessionSweeper.sweepOnce();
    expect(res.swept).toBe(1);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(updateSessSpy).toHaveBeenCalledTimes(1);
  });
});
