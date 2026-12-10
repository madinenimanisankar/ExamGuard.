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

    const cppArgs = evaluator.buildDockerArgs({
      containerName: 'eg-cpp',
      dir: '/tmp/eg-dir',
      ext: 'cpp',
      language: 'cpp',
    });
    expect(cppArgs.join(' ')).toMatch(/g\+\+ \/sandbox\/solution\.cpp/);

    const javaArgs = evaluator.buildDockerArgs({
      containerName: 'eg-java',
      dir: '/tmp/eg-dir',
      ext: 'java',
      language: 'java',
    });
    expect(javaArgs.join(' ')).toMatch(/javac -d \/tmp \/sandbox\/Main\.java/);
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

  test('executes JavaScript in isolated --permission + vm sandbox, compares outputs accurately, and blocks host FS/env access', async () => {
    delete process.env.CODE_SANDBOX_MODE;
    const codingQ = {
      type: 'coding',
      marks: 20,
      problem: { timeLimitSeconds: 4 },
      testCases: [
        { input: '5\n1 2 3 4 5', output: '15', hidden: true },
        { input: '3\n-1 1 0', output: '0', hidden: true },
      ],
    };

    const passingRes = await evaluator.evaluateSubmission(codingQ, {
      language: 'javascript',
      code: "const fs = require('fs'); const lines = fs.readFileSync(0, 'utf8').trim().split(/\\s+/); const n = Number(lines[0]); const sum = lines.slice(1, n + 1).reduce((a, b) => a + Number(b), 0); console.log(sum);",
    });
    expect(passingRes.status).toBe('evaluated');
    expect(passingRes.score).toBe(20);
    expect(passingRes.feedback).toMatch(/Passed 2\/2 hidden test cases/);

    const wrongRes = await evaluator.evaluateSubmission(codingQ, {
      language: 'javascript',
      code: 'console.log(999);',
    });
    expect(wrongRes.status).toBe('evaluated');
    expect(wrongRes.score).toBe(0);
    expect(wrongRes.feedback).toMatch(/Passed 0\/2 hidden test cases.*expected "15", got "999"/);

    const blockedRes = await evaluator.runCode({
      language: 'javascript',
      code: "console.log(process.env.JWT_SECRET || 'EMPTY'); require('fs').writeFileSync('pwn.txt', '1');",
      testCases: [{ input: '', output: 'pwned' }],
      timeLimitSeconds: 3,
    });
    expect(blockedRes.passed).toBe(0);
    expect(blockedRes.results[0].stderr).toMatch(/disabled|denied|not a function/i);
  });

  test('executes Python coding submission with stdin/stdout normalization and expected comparison', async () => {
    delete process.env.CODE_SANDBOX_MODE;
    const codingQ = {
      type: 'coding',
      marks: 10,
      problem: { timeLimitSeconds: 4 },
      testCases: [{ input: '2 3', output: '5', hidden: true }],
    };
    const res = await evaluator.evaluateSubmission(codingQ, {
      language: 'python',
      code: 'import sys\na, b = map(int, sys.stdin.read().split())\nprint(a + b)\n',
    });
    if (res.status === 'evaluated') {
      expect(res.score).toBe(10);
      expect(res.feedback).toMatch(/Passed 1\/1/);
    } else {
      expect(res.status).toBe('pending_review');
    }
  });

  test('supports single-compile Docker args and arbitrary Java public class names', () => {
    expect(evaluator.extractJavaClassName('public class Solution { public static void main(String[] a) {} }')).toBe('Solution');
    expect(evaluator.extractJavaClassName('class Helper {}')).toBe('Main');

    const cmpArgs = evaluator.buildDockerCompileArgs({
      containerName: 'eg-cmp-java',
      dir: '/tmp/work1',
      language: 'java',
      filename: 'Solution.java',
    });
    expect(cmpArgs.join(' ')).toContain('--network=none');
    expect(cmpArgs.join(' ')).toContain('javac -d /work /work/Solution.java');

    const runArgs = evaluator.buildDockerCompiledRunArgs({
      containerName: 'eg-run-java',
      dir: '/tmp/work1',
      language: 'java',
      javaClass: 'Solution',
    });
    expect(runArgs).toContain('--read-only');
    expect(runArgs).toContain('--cap-drop=ALL');
    expect(runArgs.join(' ')).toContain('java -Xmx96m -cp /work Solution');
  });

  test('JS sandbox supports HackerEarth process.stdin, readline, Buffer readFileSync(0), and reports timeMs & status', async () => {
    delete process.env.CODE_SANDBOX_MODE;

    const readlineRes = await evaluator.runCode({
      language: 'javascript',
      code: "const readline = require('readline'); const rl = readline.createInterface({ input: process.stdin }); const nums = []; rl.on('line', (l) => { if (l.trim()) nums.push(...l.trim().split(/\\s+/).map(Number)); }); rl.on('close', () => console.log(nums.reduce((a, b) => a + b, 0)));",
      testCases: [{ input: '4 6\n10', output: '20' }],
      timeLimitSeconds: 4,
    });
    expect(readlineRes.passed).toBe(1);
    expect(readlineRes.compileStatus).toBe('compiled');
    expect(readlineRes.results[0].status).toBe('passed');
    expect(readlineRes.results[0].timeMs).toBeGreaterThan(0);

    const stdinRes = await evaluator.runCode({
      language: 'javascript',
      code: "let buf = ''; process.stdin.on('data', (c) => { buf += c; }); process.stdin.on('end', () => console.log(buf.trim().toUpperCase()));",
      testCases: [{ input: 'hackerearth', output: 'HACKEREARTH' }],
      timeLimitSeconds: 4,
    });
    expect(stdinRes.passed).toBe(1);

    const emptyRes = await evaluator.runCode({
      language: 'javascript',
      code: '   ',
      testCases: [{ input: '', output: '1' }],
      timeLimitSeconds: 2,
    });
    expect(emptyRes.error).toMatch(/empty/i);
    expect(emptyRes.compileStatus).toBe('error');
  });
});
