process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Exam = require('../src/models/Exam');
const ExamSession = require('../src/models/ExamSession');
const eventQueue = require('../src/services/eventQueue');
const cache = require('../src/utils/cache');
const { signAccessToken, signAgentToken } = require('../src/middleware/auth');

describe('Desktop Companion Agent Authentication & Remote Desktop Telemetry', () => {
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

  test('rejects unauthenticated or candidate-access tokens on /api/agent/heartbeat', async () => {
    const resNoAuth = await request(app).post('/api/agent/heartbeat').send({});
    expect(resNoAuth.status).toBe(401);

    const accessToken = signAccessToken({ _id: 'cand1', role: 'candidate', tokenVersion: 0 });
    const resWrongType = await request(app)
      .post('/api/agent/heartbeat')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({});
    expect(resWrongType.status).toBe(401);
  });

  test('accepts valid agent JWT heartbeat and ingests deduplicated Parsec/TightVNC telemetry', async () => {
    const userDoc = { _id: 'cand-agent-1', email: 'cand@agent.test', role: 'candidate', tokenVersion: 0 };
    const sessionDoc = {
      _id: 'sess-agent-1',
      examId: 'exam-agent-1',
      candidateId: 'cand-agent-1',
      status: 'active',
      endsAt: new Date(Date.now() + 1800000),
      agentStatus: 'not_connected',
      agentLastSeenAt: null,
    };
    const examDoc = {
      _id: 'exam-agent-1',
      companyId: 'comp-1',
      monitoring: { agentRequired: true, prohibitedList: ['parsec', 'tightvnc'] },
    };

    const agentToken = signAgentToken(userDoc, sessionDoc);
    jest.spyOn(User, 'findById').mockReturnValue({ select: () => ({ lean: async () => userDoc }) });
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(sessionDoc);
    jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});
    jest.spyOn(Exam, 'findById').mockReturnValue({
      select: () => ({ lean: async () => examDoc }),
      lean: async () => examDoc,
    });

    const hbRes = await request(app)
      .post('/api/agent/heartbeat')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ platform: 'win32', arch: 'x64', agentVersion: '1.0.0', hostnameHash: 'abcd1234' });
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.agentStatus).toBe('active');
    expect(hbRes.body.prohibitedList).toContain('parsec');

    const enqueueSpy = jest.spyOn(eventQueue, 'enqueue').mockResolvedValue({ queued: 1 });
    const tel1 = await request(app)
      .post('/api/agent/telemetry')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        findings: [
          {
            type: 'remote_desktop',
            processName: 'microsoft.exe [renamed tvnserver.exe]',
            check: 'pe_metadata_masquerade',
            pid: 6420,
            originalFilename: 'tvnserver.exe',
            productName: 'TightVNC',
            executablePath: 'C:\\Users\\cand\\Desktop\\microsoft.exe',
            detail: 'Renamed TightVNC detected running as microsoft.exe',
          },
          { type: 'remote_desktop', processName: 'tvnserver.exe', check: 'os_process', detail: 'TightVNC Server active' },
        ],
      });
    expect(tel1.status).toBe(202);
    expect(tel1.body.accepted).toBe(2);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy.mock.calls[0][0].items[0].source).toBe('agent');
    expect(enqueueSpy.mock.calls[0][0].items[0].meta.originalFilename).toBe('tvnserver.exe');
    expect(enqueueSpy.mock.calls[0][0].items[0].meta.productName).toBe('TightVNC');

    // Immediate duplicate finding within 60s cooldown is deduplicated
    const tel2 = await request(app)
      .post('/api/agent/telemetry')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        findings: [{ type: 'remote_desktop', processName: 'microsoft.exe [renamed tvnserver.exe]', check: 'pe_metadata_masquerade' }],
      });
    expect(tel2.status).toBe(202);
    expect(tel2.body.accepted).toBe(0);
    expect(tel2.body.deduped).toBe(1);
  });

  test('marks stale agent when heartbeat exceeds timeout threshold', async () => {
    const userDoc = { _id: 'cand-stale', email: 'stale@test.com', role: 'candidate', tokenVersion: 0 };
    const candidateJwt = signAccessToken(userDoc);
    const staleDate = new Date(Date.now() - 60000);
    const sessionDoc = {
      _id: 'sess-stale',
      examId: 'exam-stale',
      candidateId: 'cand-stale',
      status: 'active',
      agentStatus: 'active',
      agentLastSeenAt: staleDate,
    };

    jest.spyOn(User, 'findById').mockReturnValue({ select: () => ({ lean: async () => userDoc }) });
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(sessionDoc);
    jest.spyOn(Exam, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'exam-stale', companyId: 'c1', monitoring: { agentRequired: true } }) }),
      lean: async () => ({ _id: 'exam-stale', companyId: 'c1', monitoring: { agentRequired: true } }),
    });
    jest.spyOn(ExamSession, 'findOneAndUpdate').mockResolvedValue(null);

    const statusRes = await request(app)
      .get('/api/attempts/session/sess-stale/agent-status')
      .set('Authorization', `Bearer ${candidateJwt}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.agentRequired).toBe(true);
    expect(statusRes.body.agentStatus).toBe('stale');
  });

  test('serves installer-info and streams built binary on /api/agent/download/:platform', async () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-agent-dist-'));
    const prevDist = process.env.AGENT_DIST_DIR;
    process.env.AGENT_DIST_DIR = tmpDist;

    try {
      const emptyInfo = await request(app).get('/api/agent/installer-info');
      expect(emptyInfo.status).toBe(200);
      expect(emptyInfo.body.platforms.win.available).toBe(false);

      const missingDl = await request(app).get('/api/agent/download/win');
      expect(missingDl.status).toBe(404);

      const badPlatform = await request(app).get('/api/agent/download/android');
      expect(badPlatform.status).toBe(400);

      fs.writeFileSync(path.join(tmpDist, 'examguard-agent.exe'), Buffer.from('MZ-dummy-binary'));

      const populatedInfo = await request(app).get('/api/agent/installer-info');
      expect(populatedInfo.status).toBe(200);
      expect(populatedInfo.body.agentVersion).toBe('2.0.0');
      expect(typeof populatedInfo.body.minAgentVersion).toBe('string');
      expect(populatedInfo.body.anyAvailable).toBe(true);
      expect(populatedInfo.body.platforms.win.available).toBe(true);
      expect(populatedInfo.body.platforms.win.filename).toBe('examguard-agent.exe');
      expect(populatedInfo.body.platforms.win.downloadUrl).toBe('/api/agent/download/win');

      const dlRes = await request(app).get('/api/agent/download/win');
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers['content-disposition']).toContain('examguard-agent.exe');
    } finally {
      if (prevDist === undefined) delete process.env.AGENT_DIST_DIR;
      else process.env.AGENT_DIST_DIR = prevDist;
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});
