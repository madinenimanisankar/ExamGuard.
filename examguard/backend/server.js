if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '16';
}
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const crypto = require('crypto');
const zlib = require('zlib');
const env = require('./src/config/env');
const connectDB = require('./src/config/db');
const routes = require('./src/routes');
const eventQueue = require('./src/services/eventQueue');
const sessionSweeper = require('./src/services/sessionSweeper');
const s3Cleanup = require('./src/services/s3Cleanup');
const redis = require('./src/services/redisClient');
const { requestTiming } = require('./src/middleware/perf');
const { notFound, errorHandler } = require('./src/middleware/error');

// Lightweight fast gzip response compression (Z_BEST_SPEED=1 cuts CPU cost on small Node hosts).
function gzipMiddleware(req, res, next) {
  const accept = req.headers['accept-encoding'] || '';
  if (!accept.includes('gzip') || req.path.endsWith('/stream')) return next();

  const origJson = res.json.bind(res);
  res.json = (body) => {
    const raw = JSON.stringify(body);
    if (Buffer.byteLength(raw) < 1024) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.send(raw);
    }
    zlib.gzip(raw, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
      if (err || res.headersSent) return origJson(body);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
    return res;
  };
  next();
}

// Strips MongoDB operator keys ($gt, $where, dotted paths) from request bodies.
function sanitizeBody(value) {
  if (Array.isArray(value)) return value.forEach(sanitizeBody);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.')) {
        delete value[key];
      } else {
        sanitizeBody(value[key]);
      }
    }
  }
}

function buildCorsOrigin() {
  const allowed = new Set(
    [env.appBaseUrl, ...(process.env.ALLOWED_ORIGINS || '').split(',')]
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  if (env.nodeEnv !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }
  return (origin, cb) => {
    if (!origin) return cb(null, true);
    const norm = origin.replace(/\/+$/, '');
    if (allowed.has(norm) || env.nodeEnv !== 'production') return cb(null, true);
    return cb(new Error('Origin not allowed by CORS'));
  };
}

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(requestTiming);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: buildCorsOrigin(), credentials: true }));
  app.use(gzipMiddleware);
  app.use(express.json({ limit: '1.5mb', type: ['application/json', 'text/plain'] }));
  app.use(cookieParser());
  app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object') sanitizeBody(req.body);
    next();
  });
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: parseInt(process.env.GLOBAL_RATE_LIMIT || '50000', 10),
      keyGenerator: (req) => {
        const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
        const token = req.cookies?.access_token || bearer;
        if (token) return `tok:${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
        return req.ip;
      },
      skip: (req) => req.path === '/api/health' || req.path === '/api/ready',
      standardHeaders: true,
      legacyHeaders: false,
    })
  );
  app.use('/api', routes);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

async function main() {
  await connectDB();
  eventQueue.startStreamConsumer();
  sessionSweeper.startSweeper();
  s3Cleanup.startCleanupScheduler();
  const app = createApp();

  const backlog = parseInt(process.env.TCP_BACKLOG || '4096', 10);
  const server = app.listen(env.port, '0.0.0.0', backlog, () => {
    console.log(`[api] ExamGuard API (pid ${process.pid}) listening on :${env.port} (backlog ${backlog})`);
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`[api] ${signal} received on pid ${process.pid} — draining...`);
    routes.setShuttingDown(true);
    server.close(async () => {
      try {
        sessionSweeper.stopSweeper();
        await eventQueue.drain();
        redis.close();
        await mongoose.disconnect();
      } catch (e) {
        console.error('[api] shutdown error:', e.message);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  main().catch((e) => {
    console.error('[api] failed to start:', e);
    process.exit(1);
  });
}

module.exports = { createApp, main };
