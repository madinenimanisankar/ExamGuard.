process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const request = require('supertest');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Exam = require('../src/models/Exam');
const ExamSession = require('../src/models/ExamSession');
const Question = require('../src/models/Question');
const Submission = require('../src/models/Submission');
const BrowserExtensionHeartbeat = require('../src/models/BrowserExtensionHeartbeat');
const eventQueue = require('../src/services/eventQueue');
const remoteRisk = require('../src/services/remoteAssistanceRiskEngine');
const forensicsService = require('../src/services/forensicsService');
const { correlateSessionIncidents } = require('../src/services/incidentCorrelationService');
const { buildEvidenceSummary } = require('../src/services/evidenceSummaryService');
const { explainSessionRisk } = require('../src/services/riskExplanationService');
const { deterministicSynthesis } = require('../src/services/aiInvestigationService');
const { computeCodeSimilarity } = require('../src/services/collusionService');
const { buildSkillMetrics } = require('../src/services/skillIntelligenceService');
const cache = require('../src/utils/cache');
const { signAccessToken } = require('../src/middleware/auth');

describe('ExamGuard 2.0: AI Copilot, Digital Forensics, Extension, Similarity, Skills & Offline Sync', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cache.delPrefix('user:');
    cache.delPrefix('exam:');
    cache.delPrefix('sess:');
  });

  test('AI Investigation Copilot correlates multi-source incidents, handles single/contradictory signals & falls back deterministically', () => {
    const now = Date.now();
    const { clusters, contradictions } = correlateSessionIncidents({
      events: [
        { type: 'tab_hidden', source: 'browser', occurredAt: new Date(now) },
        { type: 'remote_site_access', source: 'extension', occurredAt: new Date(now + 15000) },
        { type: 'remote_desktop', source: 'agent', occurredAt: new Date(now + 30000) },
      ],
      remoteDetections: [{ application: 'AnyDesk', processName: 'AnyDesk.exe', sessionStage: 'session_confirmed', confirmedSession: true, riskScore: 80 }],
    });
    expect(clusters.length).toBe(1);
    expect(clusters[0].sources).toEqual(expect.arrayContaining(['browser', 'extension', 'agent']));
    expect(contradictions.length).toBe(0);

    const { observedFacts, redactedPayload } = buildEvidenceSummary({
      session: { status: 'active', riskScore: 60, remoteAssistanceRisk: 80 },
      exam: { title: 'System Architect Assessment' },
      sortedEvents: [
        { type: 'tab_hidden', source: 'browser' },
        { type: 'remote_desktop', source: 'agent' },
      ],
      remoteDetections: [{ application: 'AnyDesk', processName: 'AnyDesk.exe', sessionStage: 'session_confirmed', confirmedSession: true, riskScore: 80 }],
      submissions: [{ status: 'evaluated' }],
    });
    expect(observedFacts.some((f) => f.includes('AnyDesk'))).toBe(true);
    expect(JSON.stringify(redactedPayload)).not.toMatch(/password|token|@/i);

    const riskInfo = explainSessionRisk({
      session: { riskScore: 60, remoteAssistanceRisk: 80 },
      sortedEvents: [{ type: 'tab_hidden', source: 'browser' }, { type: 'remote_desktop', source: 'agent' }],
      remoteDetections: [{ confirmedSession: true, riskScore: 80 }],
      clusters,
      contradictions: [],
    });
    expect(riskInfo.confidence).toBeGreaterThanOrEqual(85);
    const synth = deterministicSynthesis({ redactedPayload, clusters, contradictions, riskInfo });
    expect(synth.providerUsed).toBe('deterministic_copilot');
    expect(synth.aiAssessment).toMatch(/human investigation/i);

    // Contradictory offline + single weak signal yields lower confidence and explanation
    const weakCorr = correlateSessionIncidents({
      events: [{ type: 'face_missing', source: 'browser', occurredAt: new Date(now) }],
      remoteDetections: [],
      alerts: [],
    });
    expect(weakCorr.contradictions.length).toBe(1);
    const offlineCorr = correlateSessionIncidents({
      events: [
        { type: 'network_offline', source: 'browser', occurredAt: new Date(now) },
        { type: 'monitoring_interrupted', source: 'agent', occurredAt: new Date(now + 2000) },
      ],
    });
    expect(offlineCorr.contradictions.some((c) => /connectivity drop/i.test(c))).toBe(true);
  });

  test('Digital Forensics SHA-256 hash chain verifies authentic sequences and flags tampered records', () => {
    const sid = 'sess-for-1';
    const t1 = new Date('2026-12-15T10:00:00.000Z');
    const t2 = new Date('2026-12-15T10:01:00.000Z');

    const h1 = forensicsService.computeEventHash({
      prevHash: 'GENESIS',
      sessionId: sid,
      chainSeq: 1,
      type: 'tab_hidden',
      source: 'browser',
      serverReceivedAt: t1,
      meta: {},
    });
    const h2 = forensicsService.computeEventHash({
      prevHash: h1,
      sessionId: sid,
      chainSeq: 2,
      type: 'remote_desktop',
      source: 'agent',
      serverReceivedAt: t2,
      meta: { processName: 'AnyDesk.exe' },
    });

    const events = [
      { sessionId: sid, chainSeq: 1, prevHash: 'GENESIS', eventHash: h1, type: 'tab_hidden', source: 'browser', serverReceivedAt: t1, meta: {} },
      { sessionId: sid, chainSeq: 2, prevHash: h1, eventHash: h2, type: 'remote_desktop', source: 'agent', serverReceivedAt: t2, meta: { processName: 'AnyDesk.exe' } },
    ];
    expect(forensicsService.verifyForensicChain(events).verified).toBe(true);

    // Tamper event 1 type -> chain breaks at seq 1
    const tampered = [{ ...events[0], type: 'copy_attempt' }, events[1]];
    const checkTampered = forensicsService.verifyForensicChain(tampered);
    expect(checkTampered.verified).toBe(false);
    expect(checkTampered.brokenAtSeq).toBe(1);
  });

  test('Layer A browser extension ingestion & heartbeat enforce candidate RBAC and update session', async () => {
    const candToken = signAccessToken({ _id: 'cand-ext-1', role: 'candidate', tokenVersion: 0 });
    const hrToken = signAccessToken({ _id: 'hr-ext-1', role: 'hr', tokenVersion: 0 });

    jest.spyOn(User, 'findById').mockImplementation((id) => ({
      select: () => ({
        lean: async () =>
          id === 'cand-ext-1'
            ? { _id: 'cand-ext-1', email: 'c@t.co', role: 'candidate', status: 'active', tokenVersion: 0 }
            : { _id: 'hr-ext-1', email: 'h@t.co', role: 'hr', companyId: 'comp1', status: 'active', tokenVersion: 0 },
      }),
    }));

    const denied = await request(app)
      .post('/api/security/extension/events')
      .set('Authorization', `Bearer ${hrToken}`)
      .send({ sessionId: 's1', domain: 'assist.zoho.com' });
    expect(denied.status).toBe(403);

    jest.spyOn(ExamSession, 'findById').mockImplementation(() => {
      const doc = { _id: 's-ext-1', examId: 'ex-1', candidateId: 'cand-ext-1', status: 'active' };
      return Object.assign(Promise.resolve(doc), { select: () => ({ lean: async () => doc }) });
    });
    jest.spyOn(Exam, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'ex-1', companyId: 'comp1', status: 'published', monitoring: {} }) }),
    });
    jest.spyOn(eventQueue, 'enqueue').mockResolvedValue({ queued: 1 });
    jest.spyOn(remoteRisk, 'ingestAgentFindings').mockResolvedValue({ score: 10, level: 'low' });
    jest.spyOn(BrowserExtensionHeartbeat, 'findOneAndUpdate').mockResolvedValue({});

    const evRes = await request(app)
      .post('/api/security/extension/events')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ sessionId: 's-ext-1', domain: 'assist.zoho.com', urlHost: 'assist.zoho.com' });
    expect(evRes.status).toBe(202);
    expect(evRes.body.recorded).toBe(true);

    const hbRes = await request(app)
      .post('/api/security/extension/heartbeat')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ sessionId: 's-ext-1', extensionVersion: '2.0.0' });
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.active).toBe(true);
  });

  test('Offline answer sync enforces idempotency keys and server deadlines', async () => {
    const candToken = signAccessToken({ _id: 'cand-sync-1', role: 'candidate', tokenVersion: 0 });
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: 'cand-sync-1', email: 's@t.co', role: 'candidate', status: 'active', tokenVersion: 0 }) }),
    });

    const activeSess = {
      _id: 'sess-sync-1',
      examId: 'ex-sync-1',
      candidateId: 'cand-sync-1',
      status: 'active',
      endsAt: new Date(Date.now() + 600000),
      seenSyncKeys: [],
    };
    jest.spyOn(ExamSession, 'findById').mockResolvedValue(activeSess);
    jest.spyOn(Question, 'find').mockReturnValue({
      select: () => ({ lean: async () => [{ _id: 'q-1', marks: 5, section: 0 }] }),
    });
    const upSpy = jest.spyOn(Submission, 'findOneAndUpdate').mockResolvedValue({});
    jest.spyOn(ExamSession, 'updateOne').mockResolvedValue({});

    const res1 = await request(app)
      .post('/api/attempts/session/sess-sync-1/sync-offline')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ idempotencyKey: 'key-101', items: [{ questionId: 'q-1', answer: { selected: 2 }, timeSpentDelta: 12 }] });
    expect(res1.status).toBe(200);
    expect(res1.body.synced).toBe(1);
    expect(upSpy).toHaveBeenCalledTimes(1);

    // Replayed idempotencyKey is ignored cleanly
    activeSess.seenSyncKeys = ['key-101'];
    const resDup = await request(app)
      .post('/api/attempts/session/sess-sync-1/sync-offline')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ idempotencyKey: 'key-101', items: [{ questionId: 'q-1', answer: { selected: 2 } }] });
    expect(resDup.status).toBe(200);
    expect(resDup.body.duplicate).toBe(true);
    expect(upSpy).toHaveBeenCalledTimes(1);

    // Expired server deadline blocks buffered offline overwrite
    activeSess.endsAt = new Date(Date.now() - 10000);
    const resLate = await request(app)
      .post('/api/attempts/session/sess-sync-1/sync-offline')
      .set('Authorization', `Bearer ${candToken}`)
      .send({ idempotencyKey: 'key-102', items: [{ questionId: 'q-1', answer: { selected: 1 } }] });
    expect(resLate.status).toBe(409);
  });

  test('Code similarity & Skill Intelligence compute normalised token similarity and topic breakdown cleanly', () => {
    const a = `
      // Read array and compute sum
      function solve(nums) {
        let total = 0;
        for (let i = 0; i < nums.length; i++) {
          total += nums[i];
        }
        return total;
      }
    `;
    const renamed = `
      function compute(arr) {
        let ans = 0;
        for (let idx = 0; idx < arr.length; idx++) {
          ans += arr[idx];
        }
        return ans;
      }
    `;
    const different = `
      def bfs(graph, start):
        q = [start]
        seen = {start}
        return len(seen)
    `;
    expect(computeCodeSimilarity(a, renamed).similarity).toBeGreaterThanOrEqual(85);
    expect(computeCodeSimilarity(a, different).similarity).toBeLessThan(35);

    const metrics = buildSkillMetrics({
      exam: { _id: 'e1', companyId: 'c1', skillCriteria: ['Algorithms'] },
      session: { _id: 's1', candidateId: 'u1' },
      questions: [
        { _id: 'q1', type: 'mcq', marks: 10, topic: 'Algorithms', difficulty: 'easy' },
        { _id: 'q2', type: 'coding', marks: 20, topic: 'SQL', difficulty: 'hard' },
      ],
      submissions: [
        { questionId: 'q1', status: 'evaluated', score: 10, timeSpentSeconds: 20 },
        { questionId: 'q2', status: 'evaluated', score: 0, answer: { code: 'SELECT 1;' }, timeSpentSeconds: 90 },
      ],
    });
    expect(metrics.accuracyPct).toBe(33);
    expect(metrics.strengths).toContain('Algorithms (100%)');
    expect(metrics.improvements).toContain('SQL (0%)');
    expect(metrics.criteriaMatched).toContain('Algorithms');
    expect(metrics.avgSecondsPerQuestion).toBe(55);
  });
});
