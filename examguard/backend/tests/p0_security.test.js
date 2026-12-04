process.env.JWT_SECRET = process.env.JWT_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const evaluator = require('../src/services/evaluator');
const env = require('../src/config/env');
const User = require('../src/models/User');
const cache = require('../src/utils/cache');
const {
  cookieOptions,
  setAuthCookies,
  clearAuthCookies,
  signAccessToken,
  signRefreshToken,
  requireAuth,
} = require('../src/middleware/auth');
const eventQueue = require('../src/services/eventQueue');

describe('Phase 1 (P0) Security Fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CODE_SANDBOX_MODE;
    delete process.env.REQUIRE_DISTRIBUTED_QUEUE;
    env.nodeEnv = 'test';
    evaluator.resetSandboxCache();
  });

  test('evaluator builds hardened Docker container flags with no network and read-only rootfs', () => {
    const args = evaluator.buildDockerArgs({
      containerName: 'eg-test-1',
      dir: '/tmp/eg',
      ext: 'py',
      language: 'python',
    });
    expect(args).toContain('--network=none');
    expect(args).toContain('--read-only');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--security-opt=no-new-privileges:true');
    expect(args).toContain('--pids-limit=32');
    expect(args).toContain('--memory=128m');
    expect(args).toContain('--cpus=0.5');
    expect(args).toContain('--user=65534:65534');
  });

  test('evaluator rejects oversized code, oversized stdin, and unsupported languages', () => {
    expect(evaluator.validateExecutionInputs({ language: 'ruby', code: 'puts 1' })).toMatch(/Unsupported language/);
    expect(evaluator.validateExecutionInputs({ language: 'javascript', code: 'a'.repeat(50001) })).toMatch(/Code exceeds/);
    expect(
      evaluator.validateExecutionInputs({
        language: 'javascript',
        code: 'console.log(1)',
        testCases: [{ input: 'x'.repeat(65537), output: '1' }],
      })
    ).toMatch(/Test case input exceeds/);
  });

  test('evaluator fails closed (pending_review) when isolated sandbox is unavailable — never executes on host', async () => {
    process.env.CODE_SANDBOX_MODE = 'disabled';
    const res = await evaluator.evaluateSubmission(
      { type: 'coding', marks: 20, testCases: [{ input: '1', output: '1' }], problem: { timeLimitSeconds: 2 } },
      { language: 'javascript', code: 'require("fs").writeFileSync("/tmp/pwn","x"); console.log(1);' }
    );
    expect(res.status).toBe('pending_review');
    expect(res.score).toBe(0);
    expect(res.feedback).toMatch(/sandbox unavailable/i);
  });

  test('clearAuthCookies uses matching httpOnly, path, sameSite, and secure options in dev & prod', () => {
    env.nodeEnv = 'production';
    const cleared = [];
    const set = [];
    const res = {
      cookie: (name, _val, opts) => set.push({ name, opts }),
      clearCookie: (name, opts) => cleared.push({ name, opts }),
    };
    const fakeUser = { _id: '507f1f77bcf86cd799439011', role: 'hr', tokenVersion: 2 };
    setAuthCookies(res, fakeUser);
    clearAuthCookies(res);

    expect(cookieOptions()).toEqual({ httpOnly: true, sameSite: 'none', secure: true, path: '/' });
    expect(cleared).toEqual([
      { name: 'access_token', opts: { httpOnly: true, sameSite: 'none', secure: true, path: '/' } },
      { name: 'refresh_token', opts: { httpOnly: true, sameSite: 'none', secure: true, path: '/' } },
    ]);
    expect(set[0].opts.sameSite).toBe('none');
    expect(set[0].opts.secure).toBe(true);
  });

  test('JWT revocation rejects stale tokenVersion when user tokenVersion increments', async () => {
    const userId = '507f1f77bcf86cd799439022';
    const oldToken = signAccessToken({ _id: userId, role: 'candidate', tokenVersion: 0 });
    const refreshTok = signRefreshToken({ _id: userId, tokenVersion: 0 });
    expect(oldToken).toBeTruthy();
    expect(refreshTok).toBeTruthy();

    cache.del(`user:${userId}`);
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({
        lean: async () => ({ _id: userId, email: 'c@test.com', role: 'candidate', tokenVersion: 1 }),
      }),
    });

    const req = { cookies: { access_token: oldToken }, headers: {} };
    const next = jest.fn();
    await requireAuth(req, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(401);
    expect(err.message).toMatch(/revoked/i);
  });

  test('eventQueue fails closed in production when Redis is unavailable (no silent in-memory fallback)', async () => {
    process.env.REQUIRE_DISTRIBUTED_QUEUE = 'true';
    await expect(
      eventQueue.enqueue({
        exam: { _id: 'e1', companyId: 'c1', monitoring: {} },
        session: { _id: 's1', candidateId: 'u1' },
        items: [{ type: 'tab_hidden', occurredAt: new Date() }],
      })
    ).rejects.toMatchObject({ status: 503, code: 'DISTRIBUTED_QUEUE_UNAVAILABLE' });
  });
});
