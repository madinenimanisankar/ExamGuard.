// Evaluates candidate answers. MCQ/aptitude are checked directly.
// Coding answers execute inside:
//   Tier 1: Isolated Alpine Docker container (--network=none, --read-only, dropped capabilities, PID/memory/CPU limits)
//   Tier 2 (when Docker daemon/image is unavailable and CODE_SANDBOX_MODE !== 'disabled'):
//     - JavaScript: Fresh child process with Node `--permission` (no FS/child_process/worker access) + `node:vm` stripped context & empty env
//     - Python (non-production or CODE_SANDBOX_MODE=local): Isolated `python -I` process with empty env & strict timeout
//     - C / C++ / Java (non-production or CODE_SANDBOX_MODE=local): Compile once in isolated temp dir & run per test case (fails closed if compiler absent)
// When CODE_SANDBOX_MODE=disabled (or production requires Docker for non-JS), coding submissions fail closed to `pending_review`.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const env = require('../config/env');

const SUPPORTED_LANGUAGES = ['javascript', 'python', 'c', 'cpp', 'java'];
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

function safeProcessEnv(workDir = os.tmpdir()) {
  const safe = {
    HOME: workDir,
    TMP: workDir,
    TEMP: workDir,
    LANG: 'C.UTF-8',
  };
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'JAVA_HOME']) {
    if (process.env[key]) safe[key] = process.env[key];
  }
  return safe;
}

function classifyCaseStatus({ timedOut, exitCode, passed }) {
  if (passed) return 'passed';
  if (timedOut) return 'time_limit_exceeded';
  if (exitCode !== 0) return 'runtime_error';
  return 'wrong_answer';
}

function resetSandboxCache() {
  sandboxCache = { checkedAt: 0, available: false, reason: 'reset' };
}

function checkSandboxAvailability({ force = false } = {}) {
  if (process.env.CODE_SANDBOX_MODE === 'disabled') {
    return Promise.resolve({ available: false, mode: 'disabled', reason: 'Code sandbox disabled by configuration' });
  }
  const now = Date.now();
  if (!force && now - sandboxCache.checkedAt < 30000) {
    return Promise.resolve({ available: sandboxCache.available, mode: sandboxCache.mode || 'docker', reason: sandboxCache.reason });
  }
  return new Promise((resolve) => {
    execFile('docker', ['image', 'inspect', SANDBOX_IMAGE, '--format', '{{.Id}}'], { timeout: 2500 }, (err, stdout) => {
      if (err || !String(stdout || '').trim()) {
        sandboxCache = {
          checkedAt: Date.now(),
          available: false,
          mode: 'docker_unavailable',
          reason: 'Docker container sandbox is unavailable',
        };
      } else {
        sandboxCache = {
          checkedAt: Date.now(),
          available: true,
          mode: 'docker',
          reason: `docker:${SANDBOX_IMAGE}`,
        };
      }
      resolve({ available: sandboxCache.available, mode: sandboxCache.mode, reason: sandboxCache.reason });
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

function extractJavaClassName(code) {
  const m = String(code || '').match(/\bpublic\s+class\s+([A-Za-z_$][\w$]*)/);
  return m ? m[1] : 'Main';
}

function sourceFileFor(language, code = '') {
  if (language === 'python') return { filename: 'solution.py', ext: 'py' };
  if (language === 'c') return { filename: 'solution.c', ext: 'c' };
  if (language === 'cpp') return { filename: 'solution.cpp', ext: 'cpp' };
  if (language === 'java') {
    const className = extractJavaClassName(code);
    return { filename: `${className}.java`, ext: 'java', className };
  }
  return { filename: 'solution.js', ext: 'js' };
}

function buildDockerArgs({ containerName, dir, ext, language }) {
  let runtimeCmd;
  let tmpfsMount = '/tmp:rw,noexec,nosuid,size=32m';
  if (language === 'python') {
    runtimeCmd = [env.pythonCmd || 'python3', `/sandbox/solution.${ext}`];
  } else if (language === 'c') {
    runtimeCmd = ['sh', '-c', 'gcc /sandbox/solution.c -O2 -o /tmp/sol && /tmp/sol'];
    tmpfsMount = '/tmp:rw,nosuid,size=64m';
  } else if (language === 'cpp') {
    runtimeCmd = ['sh', '-c', 'g++ /sandbox/solution.cpp -O2 -std=c++17 -o /tmp/sol && /tmp/sol'];
    tmpfsMount = '/tmp:rw,nosuid,size=64m';
  } else if (language === 'java') {
    runtimeCmd = ['sh', '-c', 'javac -d /tmp /sandbox/Main.java && java -Xmx96m -cp /tmp Main'];
    tmpfsMount = '/tmp:rw,nosuid,size=64m';
  } else {
    runtimeCmd = [env.nodeCmd || 'node', `/sandbox/solution.${ext}`];
  }
  return [
    'run', '--rm', '-i', '--name', containerName,
    '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true', '--pids-limit=32',
    '--memory=128m', '--memory-swap=128m', '--cpus=0.5', '--user=65534:65534',
    '--tmpfs', tmpfsMount, '-e', 'HOME=/tmp',
    '-v', `${dir}:/sandbox:ro`, '--workdir', '/sandbox',
    SANDBOX_IMAGE, ...runtimeCmd,
  ];
}

function buildDockerCompileArgs({ containerName, dir, language, filename }) {
  let compileCmd;
  if (language === 'c') compileCmd = `gcc /work/${filename} -O2 -o /work/sol`;
  else if (language === 'cpp') compileCmd = `g++ /work/${filename} -O2 -std=c++17 -o /work/sol`;
  else compileCmd = `javac -d /work /work/${filename}`;
  return [
    'run', '--rm', '--name', containerName,
    '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
    '--pids-limit=32', '--memory=256m', '--memory-swap=256m', '--cpus=1',
    '--user=65534:65534', '-v', `${dir}:/work:rw`, '--workdir', '/work',
    SANDBOX_IMAGE, 'sh', '-c', compileCmd,
  ];
}

function buildDockerCompiledRunArgs({ containerName, dir, language, javaClass = 'Main' }) {
  const runtimeCmd = language === 'java'
    ? ['java', '-Xmx96m', '-cp', '/work', javaClass]
    : ['/work/sol'];
  return [
    'run', '--rm', '-i', '--name', containerName,
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
    '--pids-limit=32', '--memory=128m', '--memory-swap=128m', '--cpus=0.5',
    '--user=65534:65534', '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m',
    '-e', 'HOME=/tmp', '-v', `${dir}:/work:ro`, '--workdir', '/work',
    SANDBOX_IMAGE, ...runtimeCmd,
  ];
}

function compileOnceInContainer({ language, code }) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examguard-sbx-cmp-'));
    const { filename, className } = sourceFileFor(language, code);
    fs.writeFileSync(path.join(dir, filename), code, { mode: 0o644 });
    try { fs.chmodSync(dir, 0o777); } catch { /* ignore on win32 */ }
    const containerName = `eg-cmp-${crypto.randomBytes(6).toString('hex')}`;
    const args = buildDockerCompileArgs({ containerName, dir, language, filename });
    execFile('docker', args, { timeout: 12000 }, (err, _out, stderr) => {
      if (err) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        const msg = String(stderr || err.message || 'Compilation failed').trim().slice(0, 500);
        if (err.code === 'ENOENT' || /Cannot connect|daemon/i.test(msg)) {
          resolve({ dir: null, sandboxError: true, error: `Sandbox execution failed: ${msg}` });
        } else {
          resolve({ dir: null, compileError: msg });
        }
        return;
      }
      resolve({ dir, className: className || 'Main' });
    });
  });
}

function runCompiledCaseInContainer({ dir, language, className, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const containerName = `eg-run-${crypto.randomBytes(6).toString('hex')}`;
    const args = buildDockerCompiledRunArgs({ containerName, dir, language, javaClass: className });
    let settled = false;
    let timedOut = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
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
    child.stdin.on('error', () => {});
    child.stdin.write(stdin == null ? '' : String(stdin));
    child.stdin.end();
  });
}

function runOnceInContainer({ language, code, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examguard-sbx-'));
    const { filename, ext } = sourceFileFor(language, code);
    const file = path.join(dir, filename);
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
    child.stdin.on('error', () => {});
    child.stdin.write(stdin == null ? '' : String(stdin));
    child.stdin.end();
  });
}

const JS_VM_HARNESS = `
const vm = require('vm');
const util = require('util');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let payload;
  try { payload = JSON.parse(raw); } catch (e) { process.stderr.write('Invalid harness payload'); process.exit(1); }
  const { code, stdin, timeoutMs } = payload;
  const stdinStr = String(stdin || '');
  const fsMock = {
    readFileSync(fd, enc) {
      if (fd === 0 || fd === '/dev/stdin') {
        const hasEnc = typeof enc === 'string' || (enc && typeof enc === 'object' && enc.encoding);
        return hasEnc ? stdinStr : Buffer.from(stdinStr, 'utf8');
      }
      throw new Error('Filesystem access is disabled in coding sandbox');
    }
  };
  const stdinListeners = { data: [], end: [] };
  let stdinDispatched = false;
  const dispatchStdin = () => {
    if (stdinDispatched) return;
    stdinDispatched = true;
    queueMicrotask(() => {
      for (const fn of stdinListeners.data) fn(stdinStr);
      for (const fn of stdinListeners.end) fn();
    });
  };
  const mockStdin = {
    resume() { dispatchStdin(); return mockStdin; },
    pause() { return mockStdin; },
    setEncoding() { return mockStdin; },
    read() { return stdinStr; },
    on(ev, fn) {
      if (stdinListeners[ev]) stdinListeners[ev].push(fn);
      if (ev === 'end' || ev === 'data') dispatchStdin();
      return mockStdin;
    },
    once(ev, fn) { return mockStdin.on(ev, fn); },
  };
  const readlineMock = {
    createInterface() {
      const rlListeners = { line: [], close: [] };
      const lines = stdinStr.length ? stdinStr.replace(/\\r/g, '').split('\\n') : [];
      queueMicrotask(() => {
        for (const l of lines) {
          for (const fn of rlListeners.line) fn(l);
        }
        for (const fn of rlListeners.close) fn();
      });
      const iface = {
        on(ev, fn) { if (rlListeners[ev]) rlListeners[ev].push(fn); return iface; },
        once(ev, fn) { return iface.on(ev, fn); },
        close() {},
      };
      return iface;
    }
  };
  const safeRequire = (mod) => {
    if (mod === 'fs' || mod === 'node:fs') return fsMock;
    if (mod === 'readline' || mod === 'node:readline') return readlineMock;
    throw new Error('Module "' + mod + '" is blocked in coding sandbox');
  };
  const customConsole = {
    log: (...args) => process.stdout.write(args.map((a) => typeof a === 'string' ? a : util.inspect(a)).join(' ') + '\\n'),
    info: (...args) => process.stdout.write(args.map((a) => typeof a === 'string' ? a : util.inspect(a)).join(' ') + '\\n'),
    warn: (...args) => process.stderr.write(args.map((a) => typeof a === 'string' ? a : util.inspect(a)).join(' ') + '\\n'),
    error: (...args) => process.stderr.write(args.map((a) => typeof a === 'string' ? a : util.inspect(a)).join(' ') + '\\n'),
  };
  const ctx = vm.createContext({
    console: customConsole,
    require: safeRequire,
    Buffer,
    Math, Date, JSON, RegExp, Map, Set, WeakMap, WeakSet, Array, Object, Number, String, Boolean, BigInt, Error, TypeError, RangeError, SyntaxError, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    setTimeout, clearTimeout,
    process: { env: {}, stdin: mockStdin, stdout: { write: (s) => process.stdout.write(String(s)) }, stderr: { write: (s) => process.stderr.write(String(s)) }, exit: () => {} },
  }, { codeGeneration: { strings: false, wasm: false } });
  try {
    vm.runInNewContext(code, ctx, { timeout: Math.max(500, Number(timeoutMs) || 4000) });
  } catch (err) {
    const cleanErr = err && err.message ? ((err.name || 'Error') + ': ' + err.message) : String(err);
    process.stderr.write(cleanErr);
    process.exitCode = 1;
  }
});
`;

function nodePermissionArgs() {
  const major = parseInt(String(process.versions?.node || '22').split('.')[0], 10);
  if (major >= 22) return ['--permission'];
  if (major >= 20) return ['--experimental-permission'];
  return [];
}

function runOnceJsIsolated({ code, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let timedOut = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      resolve({ ...r, timeMs: Math.max(1, Date.now() - started) });
    };

    const nodeBin = process.execPath || env.nodeCmd || 'node';
    const child = spawn(nodeBin, [...nodePermissionArgs(), '-e', JS_VM_HARNESS], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: safeProcessEnv(),
    });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs + 500);

    child.stdout.on('data', (d) => { if (stdout.length < 200000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 100000) stderr += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      finish({ stdout: '', stderr: '', timedOut: false, sandboxError: true, error: `JS sandbox failed: ${e.message}` });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      finish({ stdout, stderr, timedOut, exitCode });
    });
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify({ code, stdin: stdin == null ? '' : String(stdin), timeoutMs }));
    child.stdin.end();
  });
}

function spawnPythonCandidate(bins, idx, file, dir, stdin, timeoutMs, resolve) {
  if (idx >= bins.length) {
    resolve({ stdout: '', stderr: '', timedOut: false, sandboxError: true, error: 'Python runtime unavailable on server' });
    return;
  }
  const started = Date.now();
  const pyBin = bins[idx];
  let settled = false;
  let timedOut = false;
  const finish = (r) => {
    if (settled) return;
    settled = true;
    resolve({ ...r, timeMs: Math.max(1, Date.now() - started) });
  };
  const child = spawn(pyBin, ['-I', file], {
    cwd: dir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: safeProcessEnv(dir),
  });
  let stdout = '';
  let stderr = '';
  const timer = setTimeout(() => {
    timedOut = true;
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }, timeoutMs);
  child.stdout.on('data', (d) => { if (stdout.length < 200000) stdout += d; });
  child.stderr.on('data', (d) => { if (stderr.length < 100000) stderr += d; });
  child.on('error', (e) => {
    clearTimeout(timer);
    if (e.code === 'ENOENT' && idx + 1 < bins.length) {
      settled = true;
      spawnPythonCandidate(bins, idx + 1, file, dir, stdin, timeoutMs, resolve);
      return;
    }
    finish({ stdout: '', stderr: '', timedOut: false, sandboxError: true, error: `Python runtime unavailable: ${e.message}` });
  });
  child.on('close', (exitCode) => {
    clearTimeout(timer);
    finish({ stdout, stderr, timedOut, exitCode });
  });
  child.stdin.on('error', () => {});
  child.stdin.write(stdin == null ? '' : String(stdin));
  child.stdin.end();
}

function runOncePythonIsolated({ code, stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examguard-py-'));
    const file = path.join(dir, 'solution.py');
    fs.writeFileSync(file, code, { mode: 0o444 });

    const bins = [...new Set([env.pythonCmd, process.platform === 'win32' ? 'python' : 'python3', 'python3', 'python'].filter(Boolean))];
    spawnPythonCandidate(bins, 0, file, dir, stdin, timeoutMs, (res) => {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve(res);
    });
  });
}

function runCompiledSuiteLocal({ language, code, testCases, timeoutMs }) {
  return new Promise((resolve) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examguard-cmp-'));
    const { filename, className } = sourceFileFor(language, code);
    const srcFile = path.join(dir, filename);
    fs.writeFileSync(srcFile, code, { mode: 0o444 });

    const outBin = path.join(dir, process.platform === 'win32' ? 'sol.exe' : 'sol');
    const compiler = language === 'c' ? 'gcc' : language === 'cpp' ? 'g++' : 'javac';
    const compileArgs =
      language === 'java'
        ? ['-d', dir, srcFile]
        : language === 'cpp'
          ? [srcFile, '-O2', '-std=c++17', '-o', outBin]
          : [srcFile, '-O2', '-o', outBin];

    const cleanup = () => {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    };

    execFile(compiler, compileArgs, { timeout: 12000, env: safeProcessEnv(dir) }, async (cErr, _cOut, cStderr) => {
      if (cErr) {
        cleanup();
        if (cErr.code === 'ENOENT') {
          resolve({ sandboxUnavailable: true, error: `${compiler} compiler unavailable — queued for manual review`, results: [] });
          return;
        }
        const msg = String(cStderr || cErr.message || 'Compilation failed').trim().slice(0, 800);
        resolve({ sandboxUnavailable: false, compileError: msg, results: [] });
        return;
      }

      const results = [];
      for (let idx = 0; idx < testCases.length; idx += 1) {
        const tc = testCases[idx];
        const caseStart = Date.now();
        const runOne = await new Promise((done) => {
          let settled = false;
          let timedOut = false;
          const cmd = language === 'java' ? 'java' : outBin;
          const cmdArgs = language === 'java' ? ['-Xmx96m', '-cp', dir, className || 'Main'] : [];
          const child = spawn(cmd, cmdArgs, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: safeProcessEnv(dir) });
          let stdout = '';
          let stderr = '';
          const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
          }, timeoutMs);
          child.stdout.on('data', (d) => { if (stdout.length < 200000) stdout += d; });
          child.stderr.on('data', (d) => { if (stderr.length < 100000) stderr += d; });
          child.on('error', (e) => {
            clearTimeout(timer);
            if (!settled) { settled = true; done({ sandboxError: true, error: e.message }); }
          });
          child.on('close', (exitCode) => {
            clearTimeout(timer);
            if (!settled) { settled = true; done({ stdout, stderr, timedOut, exitCode }); }
          });
          child.stdin.on('error', () => {});
          child.stdin.write(tc.input == null ? '' : String(tc.input));
          child.stdin.end();
        });
        if (runOne.sandboxError) {
          cleanup();
          resolve({ sandboxUnavailable: true, error: runOne.error, results: [] });
          return;
        }
        const expected = normalizeOut(tc.output);
        const actual = normalizeOut(runOne.stdout);
        const passed = !runOne.timedOut && runOne.exitCode === 0 && actual === expected;
        results.push({
          index: idx + 1,
          passed,
          status: classifyCaseStatus({ timedOut: runOne.timedOut, exitCode: runOne.exitCode, passed }),
          timedOut: runOne.timedOut,
          timeMs: Math.max(1, Date.now() - caseStart),
          actual: actual.slice(0, 500),
          expected: expected.slice(0, 500),
          stderr: String(runOne.stderr || '').trim().slice(0, 500),
        });
      }
      cleanup();
      resolve({ sandboxUnavailable: false, results });
    });
  });
}

async function runCode({ language, code, testCases, timeLimitSeconds }) {
  const inputErr = validateExecutionInputs({ language, code, testCases });
  if (inputErr) {
    return { passed: 0, total: 0, results: [], error: inputErr, sandboxUnavailable: false, compileStatus: 'error' };
  }
  if (!String(code || '').trim()) {
    return { passed: 0, total: (testCases || []).length, results: [], error: 'Source code cannot be empty', sandboxUnavailable: false, compileStatus: 'error' };
  }

  if (process.env.CODE_SANDBOX_MODE === 'disabled') {
    return {
      passed: 0,
      total: Math.min((testCases || []).length, MAX_TEST_CASES),
      results: [],
      sandboxUnavailable: true,
      error: 'Automated code execution is disabled (isolated container sandbox unavailable)',
    };
  }

  const sandbox = await checkSandboxAvailability();
  const useDocker = sandbox.available;
  const allowLocalFallback = env.nodeEnv !== 'production' || process.env.CODE_SANDBOX_MODE === 'local';

  if (!useDocker && language !== 'javascript' && !allowLocalFallback) {
    return {
      passed: 0,
      total: Math.min((testCases || []).length, MAX_TEST_CASES),
      results: [],
      sandboxUnavailable: true,
      error: `${language} sandbox container unavailable in production — queued for manual review`,
    };
  }

  await acquireRunnerSlot();
  try {
    const timeoutMs = Math.min(Math.max(Number(timeLimitSeconds) || 5, 1), 15) * 1000;
    const bounded = (testCases || []).slice(0, MAX_TEST_CASES);

    if (useDocker && ['c', 'cpp', 'java'].includes(language)) {
      const cmp = await compileOnceInContainer({ language, code });
      if (cmp.sandboxError) {
        return { passed: 0, total: bounded.length, results: [], sandboxUnavailable: true, error: cmp.error };
      }
      if (cmp.compileError) {
        return { passed: 0, total: bounded.length, results: [], sandboxUnavailable: false, compileStatus: 'error', error: `Compile error: ${cmp.compileError}` };
      }
      try {
        const results = [];
        for (let idx = 0; idx < bounded.length; idx += 1) {
          const tc = bounded[idx];
          const caseStart = Date.now();
          const r = await runCompiledCaseInContainer({
            dir: cmp.dir,
            language,
            className: cmp.className,
            stdin: tc.input,
            timeoutMs,
          });
          if (r.sandboxError) {
            return { passed: 0, total: bounded.length, results: [], sandboxUnavailable: true, error: r.error };
          }
          const expected = normalizeOut(tc.output);
          const actual = normalizeOut(r.stdout);
          const passed = !r.timedOut && r.exitCode === 0 && actual === expected;
          results.push({
            index: idx + 1,
            passed,
            status: classifyCaseStatus({ timedOut: r.timedOut, exitCode: r.exitCode, passed }),
            timedOut: r.timedOut,
            timeMs: Math.max(1, Date.now() - caseStart),
            actual: actual.slice(0, 500),
            expected: expected.slice(0, 500),
            stderr: String(r.stderr || '').trim().slice(0, 500),
          });
        }
        return { passed: results.filter((r) => r.passed).length, total: results.length, results, error: null, sandboxUnavailable: false, compileStatus: 'compiled' };
      } finally {
        try { fs.rmSync(cmp.dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }

    if (!useDocker && ['c', 'cpp', 'java'].includes(language)) {
      const cmpOut = await runCompiledSuiteLocal({ language, code, testCases: bounded, timeoutMs });
      if (cmpOut.sandboxUnavailable) {
        return { passed: 0, total: bounded.length, results: [], sandboxUnavailable: true, error: cmpOut.error };
      }
      if (cmpOut.compileError) {
        return { passed: 0, total: bounded.length, results: [], sandboxUnavailable: false, compileStatus: 'error', error: `Compile error: ${cmpOut.compileError}` };
      }
      const passed = cmpOut.results.filter((r) => r.passed).length;
      return { passed, total: cmpOut.results.length, results: cmpOut.results, error: null, sandboxUnavailable: false, compileStatus: 'compiled' };
    }

    const results = [];
    for (let idx = 0; idx < bounded.length; idx += 1) {
      const tc = bounded[idx];
      const caseStart = Date.now();
      let r;
      if (useDocker) {
        r = await runOnceInContainer({ language, code, stdin: tc.input, timeoutMs });
      } else if (language === 'javascript') {
        r = await runOnceJsIsolated({ code, stdin: tc.input, timeoutMs });
      } else {
        r = await runOncePythonIsolated({ code, stdin: tc.input, timeoutMs });
      }

      if (r.sandboxError) {
        return {
          passed: 0,
          total: bounded.length,
          results: [],
          sandboxUnavailable: true,
          error: r.error || 'Automated code execution is disabled (sandbox unavailable)',
        };
      }
      const expected = normalizeOut(tc.output);
      const actual = normalizeOut(r.stdout);
      const passed = !r.timedOut && r.exitCode === 0 && actual === expected;
      results.push({
        index: idx + 1,
        passed,
        status: classifyCaseStatus({ timedOut: r.timedOut, exitCode: r.exitCode, passed }),
        timedOut: r.timedOut,
        timeMs: r.timeMs || Math.max(1, Date.now() - caseStart),
        actual: actual.slice(0, 500),
        expected: expected.slice(0, 500),
        stderr: String(r.stderr || '').trim().slice(0, 500),
      });
    }
    const passed = results.filter((r) => r.passed).length;
    return { passed, total: results.length, results, error: null, sandboxUnavailable: false, compileStatus: 'compiled' };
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
    if (out.error) {
      return { score: 0, status: 'evaluated', feedback: out.error };
    }
    const ratio = out.total ? out.passed / out.total : 0;
    const score = Math.round(question.marks * ratio * 100) / 100;
    const summaryParts = (out.results || []).map((r) =>
      r.passed
        ? `TC${r.index}: PASS`
        : r.timedOut
          ? `TC${r.index}: TIMEOUT`
          : r.stderr
            ? `TC${r.index}: ERR (${r.stderr.split('\n')[0].slice(0, 80)})`
            : `TC${r.index}: FAIL (expected "${r.expected.slice(0, 40)}", got "${r.actual.slice(0, 40)}")`
    );
    return {
      score,
      status: 'evaluated',
      feedback: `Passed ${out.passed}/${out.total} hidden test cases${summaryParts.length ? ' — ' + summaryParts.join('; ') : ''}`,
    };
  }
  return { score: 0, status: 'pending_review', feedback: 'Awaiting manual review' };
}

module.exports = {
  SUPPORTED_LANGUAGES,
  MAX_CODE_BYTES,
  MAX_STDIN_BYTES,
  MAX_TEST_CASES,
  buildDockerArgs,
  buildDockerCompileArgs,
  buildDockerCompiledRunArgs,
  extractJavaClassName,
  validateExecutionInputs,
  checkSandboxAvailability,
  resetSandboxCache,
  normalizeOut,
  evaluateMcq,
  evaluateSubmission,
  runCode,
};
