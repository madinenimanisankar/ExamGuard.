const crypto = require('crypto');

const SLOW_MS = parseInt(process.env.PERF_SLOW_MS || '450', 10);
const LOG_ALL = process.env.PERF_LOG === 'true';

/**
 * Lightweight request-ID + Server-Timing instrumentation.
 * Never logs request bodies, passwords, cookies, or authorization headers.
 */
function requestTiming(req, res, next) {
  const reqId = req.headers['x-request-id']
    ? String(req.headers['x-request-id']).slice(0, 64)
    : crypto.randomBytes(6).toString('hex');
  const startNs = process.hrtime.bigint();
  const marks = Object.create(null);

  req.requestId = reqId;
  req.perf = {
    mark(name, durationMs) {
      if (Number.isFinite(durationMs)) marks[name] = (marks[name] || 0) + durationMs;
    },
    async measure(name, fn) {
      const t0 = process.hrtime.bigint();
      try {
        return await fn();
      } finally {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        marks[name] = (marks[name] || 0) + ms;
      }
    },
  };

  res.setHeader('X-Request-Id', reqId);

  const origEnd = res.end;
  res.end = function wrappedEnd(...args) {
    const totalMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    if (!res.headersSent) {
      const parts = [`app;dur=${totalMs.toFixed(1)}`];
      for (const [k, v] of Object.entries(marks)) {
        parts.push(`${k};dur=${v.toFixed(1)}`);
      }
      res.setHeader('Server-Timing', parts.join(', '));
    }
    if (LOG_ALL || totalMs >= SLOW_MS) {
      if (process.env.NODE_ENV !== 'test') {
        console.log(JSON.stringify({
          tag: 'perf',
          requestId: reqId,
          method: req.method,
          path: req.baseUrl ? `${req.baseUrl}${req.path}` : req.path,
          status: res.statusCode,
          totalMs: +totalMs.toFixed(1),
          phases: Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, +v.toFixed(1)])),
        }));
      }
    }
    return origEnd.apply(this, args);
  };

  next();
}

module.exports = { requestTiming };
