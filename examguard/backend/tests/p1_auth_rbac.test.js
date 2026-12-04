process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const bcryptjs = require('bcryptjs');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Company = require('../src/models/Company');
const Exam = require('../src/models/Exam');
const LoginAttempt = require('../src/models/LoginAttempt');
const AuditLog = require('../src/models/AuditLog');
const mailer = require('../src/services/mailer');
const cache = require('../src/utils/cache');
const { signAccessToken } = require('../src/middleware/auth');

describe('Phase 2 (P1) Auth, RBAC, Validation & Mailer Supertest Suite', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('user:');
    cache.delPrefix('company:');
  });

  test('GET /api/health returns 200 ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('POST /api/auth/login supports existing bcryptjs $2a$ password hashes via native bcrypt', async () => {
    const legacyHash = await bcryptjs.hash('Hr@12345', 10);
    expect(legacyHash.startsWith('$2a$') || legacyHash.startsWith('$2b$')).toBe(true);

    jest.spyOn(LoginAttempt, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) });
    jest.spyOn(User, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({
          _id: '507f1f77bcf86cd799439011',
          name: 'Aarti',
          email: 'hr@examguard.test',
          role: 'hr',
          companyId: '507f1f77bcf86cd799439012',
          emailVerified: true,
          tokenVersion: 0,
          passwordHash: legacyHash,
        }),
      }),
    });
    jest.spyOn(Company, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: '507f1f77bcf86cd799439012', name: 'Acme', status: 'verified' }) }),
    });
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const res = await request(app).post('/api/auth/login').send({ email: 'hr@examguard.test', password: 'Hr@12345' });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('hr@examguard.test');
    expect(res.headers['set-cookie']?.some((c) => c.startsWith('access_token='))).toBe(true);
  });

  test('POST /api/auth/logout-all increments tokenVersion and clears cookies', async () => {
    const uid = '507f1f77bcf86cd799439033';
    const token = signAccessToken({ _id: uid, role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: uid, email: 'hr@acme.com', role: 'hr', tokenVersion: 0 }) }),
    });
    const incSpy = jest.spyOn(User, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    jest.spyOn(AuditLog, 'create').mockResolvedValue({});

    const res = await request(app).post('/api/auth/logout-all').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(incSpy).toHaveBeenCalledWith({ _id: uid }, { $inc: { tokenVersion: 1 } });
  });

  test('POST /api/auth/resend-verification passes request baseUrl to mailer', async () => {
    const uid = '507f1f77bcf86cd799439044';
    const token = signAccessToken({ _id: uid, role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById')
      .mockReturnValueOnce({
        select: () => ({ lean: async () => ({ _id: uid, email: 'hr@acme.com', role: 'hr', emailVerified: false, tokenVersion: 0 }) }),
      })
      .mockResolvedValueOnce({
        _id: uid,
        name: 'HR',
        email: 'hr@acme.com',
        emailVerified: false,
        save: jest.fn().mockResolvedValue(true),
      });
    const mailSpy = jest.spyOn(mailer, 'sendVerificationEmail').mockResolvedValue({ ok: true });

    const res = await request(app)
      .post('/api/auth/resend-verification')
      .set('Host', 'exams.example.com')
      .set('X-Forwarded-Proto', 'https')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(mailSpy).toHaveBeenCalledWith(expect.objectContaining({ email: 'hr@acme.com' }), expect.any(String), 'https://exams.example.com');
  });

  test('RBAC blocks candidate from HR routes (403) and scopedExam returns 404 on foreign company', async () => {
    const candUid = '507f1f77bcf86cd799439055';
    const candToken = signAccessToken({ _id: candUid, role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: candUid, email: 'c@test.com', role: 'candidate', tokenVersion: 0 }) }),
    });
    const res1 = await request(app).get('/api/exams').set('Authorization', `Bearer ${candToken}`);
    expect(res1.status).toBe(403);

    const hrUid = '507f1f77bcf86cd799439066';
    const hrToken = signAccessToken({ _id: hrUid, role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: hrUid, email: 'hr@a.com', role: 'hr', companyId: 'compA', tokenVersion: 0 }) }),
    });
    jest.spyOn(Exam, 'findById').mockResolvedValue({ _id: 'exam1', companyId: 'compB' });

    const res2 = await request(app).get('/api/exams/exam1').set('Authorization', `Bearer ${hrToken}`);
    expect(res2.status).toBe(404);
  });

  test('API validation rejects exam creation with empty questionTypes and invalid security event', async () => {
    const hrUid = '507f1f77bcf86cd799439077';
    const hrToken = signAccessToken({ _id: hrUid, role: 'hr', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: hrUid, email: 'hr@a.com', role: 'hr', companyId: 'compA', tokenVersion: 0 }) }),
    });

    const badExam = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${hrToken}`)
      .send({
        title: 'Test',
        jobRole: 'Dev',
        startAt: new Date().toISOString(),
        endAt: new Date(Date.now() + 3600000).toISOString(),
        durationMinutes: 30,
        questionTypes: [],
      });
    expect(badExam.status).toBe(400);

    const candUid = '507f1f77bcf86cd799439088';
    const candToken = signAccessToken({ _id: candUid, role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: candUid, email: 'c@a.com', role: 'candidate', tokenVersion: 0 }) }),
    });
    const badEvt = await request(app)
      .post('/api/security/events')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ sessionId: 's1', type: 'not_a_real_event' });
    expect(badEvt.status).toBe(400);
  });
});
