const evaluator = require('../src/services/evaluator');

describe('Coding Sandbox Security & Fail-Closed Hardening (Phase 6)', () => {
  const prevMode = process.env.CODE_SANDBOX_MODE;

  beforeEach(() => {
    evaluator.resetSandboxCache();
  });

  afterAll(() => {
    if (prevMode === undefined) delete process.env.CODE_SANDBOX_MODE;
    else process.env.CODE_SANDBOX_MODE = prevMode;
    evaluator.resetSandboxCache();
  });

  test('buildDockerArgs enforces strict container isolation flags', () => {
    const args = evaluator.buildDockerArgs({
      containerName: 'eg-test-box',
      dir: '/tmp/eg-dir',
      ext: 'py',
      language: 'python',
    });
    expect(args).toContain('--network=none');
    expect(args).toContain('--read-only');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--security-opt=no-new-privileges:true');
    expect(args).toContain('--pids-limit=32');
    expect(args).toContain('--memory=128m');
    expect(args).toContain('--memory-swap=128m');
    expect(args).toContain('--cpus=0.5');
    expect(args).toContain('--user=65534:65534');
    expect(args).toContain('/tmp/eg-dir:/sandbox:ro');
    expect(args).toContain('/tmp:rw,noexec,nosuid,size=32m');
  });

  test('validateExecutionInputs rejects unsupported languages and oversized payloads', () => {
    expect(evaluator.validateExecutionInputs({ language: 'bash', code: 'rm -rf /', testCases: [] })).toMatch(
      /Unsupported language/i
    );
    expect(
      evaluator.validateExecutionInputs({
        language: 'javascript',
        code: 'x'.repeat(evaluator.MAX_CODE_BYTES + 1),
        testCases: [],
      })
    ).toMatch(/exceeds maximum/i);
    expect(
      evaluator.validateExecutionInputs({
        language: 'python',
        code: 'print(1)',
        testCases: [{ input: 'A'.repeat(evaluator.MAX_STDIN_BYTES + 1), output: '1' }],
      })
    ).toMatch(/input exceeds maximum/i);
  });

  test('evaluateSubmission fails closed to pending_review without executing untrusted code on host', async () => {
    process.env.CODE_SANDBOX_MODE = 'disabled';
    const maliciousQuestion = {
      type: 'coding',
      marks: 20,
      problem: { timeLimitSeconds: 2 },
      testCases: [{ input: '1 2', output: '3', hidden: true }],
    };
    const maliciousAnswer = {
      language: 'javascript',
      code: "const fs = require('fs'); while (true) {} // must never run on host",
    };

    const res = await evaluator.evaluateSubmission(maliciousQuestion, maliciousAnswer);
    expect(res.status).toBe('pending_review');
    expect(res.score).toBe(0);
    expect(res.feedback).toMatch(/sandbox unavailable/i);
  });

  test('evaluateMcq applies exam-level defaultNegative when question negativeMarks is omitted', () => {
    const q = { type: 'mcq', marks: 4, negativeMarks: 0, correctIndex: 1 };
    const wrongDefault = evaluator.evaluateMcq(q, 0, { enabled: true, defaultNegative: 1 });
    expect(wrongDefault).toEqual({ score: -1, correct: false });

    const skipped = evaluator.evaluateMcq(q, null, { enabled: true, defaultNegative: 1 });
    expect(skipped).toEqual({ score: 0, correct: false });

    const correct = evaluator.evaluateMcq(q, 1, { enabled: true, defaultNegative: 1 });
    expect(correct).toEqual({ score: 4, correct: true });
  });
});
