// Evaluates candidate answers. MCQ/aptitude are checked directly.
// Coding answers execute ONLY inside an isolated Docker container (--network=none,
// --read-only, dropped capabilities, memory/CPU/PID limits). If the container
// sandbox is unavailable, automated execution fails closed and queues for manual review;
// untrusted code is NEVER executed directly on the host.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const env = require('../config/env');

const SUPPORTED_LANGUAGES = ['javascript', 'python'];
const MAX_CODE_BYTES = 50000;
const MAX_STDIN_BYTES = 65536;
const MAX_TEST_CASES = 20;
const MAX_CONCURRENT_RUNS = parseInt(process.env.MAX_CONCURRENT_CODE_RUNS || '8', 10);
const SANDBOX_IMAGE = process.env.SANDBOX_DOCKER_IMAGE || 'examguard-sandbox:latest';

let activeRuns = 0;
const waitQueue = [];
let sandboxCache = { checkedAt: 0, available: false, reason: 'uninitialized' };

function acquireRunnerSlot() {
  if (activeRuns < MAX_CONCURRENT_RUNS) {
    activeRuns += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(resolve);
  });
}

function releaseRunnerSlot() {
  const next = waitQueue.shift();
  if (next) next();
  else activeRuns = Math.max(0, activeRuns - 1);
}

function normalizeOut(s) {
  return String(s == null ? '' : s).replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).join('\n').trim();
}

function resetSandboxCache() {
  sandboxCache = { checkedAt: 0, available: false, reason: 'reset' };
}

function checkSandboxAvailability({ force = false } = {}) {
  if (process.env.CODE_SANDBOX_MODE === 'disabled') {
    return Promise.resolve({ available: false, reason: 'Code sandbox disabled by configuration' });
  }
  const now = Date.now();
  if (!force && now - sandboxCache.checkedAt < 30000) {
    return Promise.resolve({ available: sandboxCache.available, reason: sandboxCache.reason });
  }
  return new Promise((resolve) => {
    execFile('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 2500 }, (err, stdout) => {
      if (err || !String(stdout || '').trim()) {
        sandboxCache = {
          checkedAt: Date.now(),
          available: false,
          reason: 'Docker container sandbox is unavailable',
        };
      } else {
        sandboxCache = {
          checkedAt: Date.now(),
          available: true,
          reason: `docker:${String(stdout).trim()}`,
        };
      }
      resolve({ available: sandboxCache.available, reason: sandboxCache.reason });
    });
  });
}

function validateExecutionInputs({ language, code, testCases }) {
  if (!SUPPORTED_LANGUAGES.includes(language)) {
    return `Unsupported language: ${language}`;
  }
  if (typeof code !== 'string' || Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    return `Code exceeds maximum allowed size (${MAX_CODE_BYTES} bytes)`;
  }
  if (Array.isArray(testCases)) {
    for (const tc of testCases.slice(0, MAX_TEST_CASES)) {
      if (Buffer.byteLength(String(tc?.input || ''), 'utf8') > MAX_STDIN_BYTES) {
        return `Test case input exceeds maximum allowed size (${MAX_STDIN_BYTES} bytes)`;
      }
    }
  }
  return null;
}

function buildDockerArgs({ containerName, dir, ext, language }) {
  const runtimeCmd = language === 'python' ? [env.pythonCmd || 'python3', `/sandbox/solution.${ext}`] : [env.nodeCmd || 'node', `/sandbox/solution.${ext}`];
  return [
    'run',
    '--rm',
    '-i',
    '--name', containerName,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--pids-limit=32',
    '--memory=128m',
    '--memory-swap=128m',
    '--cpus=0.5',
    '--user=65534:65534',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m',
    '-e', 'HOME=/tmp',
    '-v', `${dir}:/sandbox:ro`,
    '--workdir', '/sandbox',
    SANDBOX_IMAGE,
    ...runtimeCmd,
  ];
}

function runOnceInContainer({ language, code, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examguard-sbx-'));
    const ext = language === 'python' ? 'py' : 'js';
    const file = path.join(dir, `solution.${ext}`);
    fs.writeFileSync(file, code, { mode: 0o444 });
    const containerName = `eg-run-${crypto.randomBytes(6).toString('hex')}`;
    const args = buildDockerArgs({ containerName, dir, ext, language });

    let settled = false;
    let timedOut = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve(r);
    };

    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      timedOut = true;
      execFile('docker', ['rm', '-f', containerName], { timeout: 3000 }, () => {});
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);

    child.stdout.on('data', (d) => { if (stdout.length < 200000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 100000) stderr += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      finish({ stdout: '', stderr: '', timedOut: false, sandboxError: true, error: `Sandbox execution failed: ${e.message}` });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      finish({ stdout, stderr, timedOut, exitCode });
    });
    child.stdin.on('error', () => { /* program may not read stdin */ });
    child.stdin.write(stdin == null ? '' : String(stdin));
    child.stdin.end();
  });
}

async function runCode({ language, code, testCases, timeLimitSeconds }) {
  const inputErr = validateExecutionInputs({ language, code, testCases });
  if (inputErr) {
    return { passed: 0, total: 0, results: [], error: inputErr, sandboxUnavailable: false };
  }

  const sandbox = await checkSandboxAvailability();
  if (!sandbox.available) {
    return {
      passed: 0,
      total: Math.min((testCases || []).length, MAX_TEST_CASES),
      results: [],
      sandboxUnavailable: true,
      error: 'Automated code execution is disabled (isolated container sandbox unavailable)',
    };
  }

  await acquireRunnerSlot();
  try {
    const timeoutMs = Math.min(Math.max(Number(timeLimitSeconds) || 5, 1), 15) * 1000;
    const results = [];
    let error = null;
    for (const tc of (testCases || []).slice(0, MAX_TEST_CASES)) {
      const r = await runOnceInContainer({ language, code, stdin: tc.input, timeoutMs });
      if (r.error) {
        error = r.error;
        results.push({ passed: false, timedOut: false });
        break;
      }
      results.push({ passed: !r.timedOut && normalizeOut(r.stdout) === normalizeOut(tc.output), timedOut: r.timedOut });
    }
    const passed = results.filter((r) => r.passed).length;
    return { passed, total: results.length, results, error, sandboxUnavailable: false };
  } finally {
    releaseRunnerSlot();
  }
}

function evaluateMcq(question, selected, examNegativeMarking = null) {
  const answered = selected != null && selected !== -1;
  const correct = answered && Number(selected) === Number(question.correctIndex);
  const perQuestionNeg = Number(question.negativeMarks || 0);
  const defaultNeg = examNegativeMarking?.enabled ? Number(examNegativeMarking.defaultNegative || 0) : 0;
  const effectiveNeg = Math.min(question.marks || 0, perQuestionNeg > 0 ? perQuestionNeg : defaultNeg);
  const score = correct ? question.marks : answered && effectiveNeg > 0 ? -effectiveNeg : 0;
  return { score, correct };
}

async function evaluateSubmission(question, answer, exam = null) {
  if (question.type === 'mcq' || question.type === 'aptitude') {
    const { score, correct } = evaluateMcq(question, answer?.selected, exam?.negativeMarking || null);
    return { score, status: 'evaluated', feedback: !answer || answer.selected == null ? 'Not answered' : correct ? 'Correct answer' : 'Incorrect answer' };
  }
  if (question.type === 'coding') {
    if (!answer?.code || !answer.code.trim()) return { score: 0, status: 'evaluated', feedback: 'No code submitted' };
    const out = await runCode({
      language: answer.language || 'javascript',
      code: answer.code,
      testCases: question.testCases,
      timeLimitSeconds: question.problem?.timeLimitSeconds || 5,
    });
    if (out.sandboxUnavailable) {
      return {
        score: 0,
        status: 'pending_review',
        feedback: 'Automated code sandbox unavailable — submission queued for manual review',
      };
    }
    const ratio = out.total ? out.passed / out.total : 0;
    const score = Math.round(question.marks * ratio * 100) / 100;
    return { score, status: 'evaluated', feedback: out.error || `Passed ${out.passed}/${out.total} hidden test cases` };
  }
  // descriptive: manual review by authorized reviewers
  return { score: 0, status: 'pending_review', feedback: 'Awaiting manual review' };
}

module.exports = {
  SUPPORTED_LANGUAGES,
  MAX_CODE_BYTES,
  MAX_STDIN_BYTES,
  MAX_TEST_CASES,
  buildDockerArgs,
  validateExecutionInputs,
  checkSandboxAvailability,
  resetSandboxCache,
  evaluateMcq,
  evaluateSubmission,
  runCode,
};
