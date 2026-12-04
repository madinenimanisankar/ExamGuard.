// Distributed-safe security event queue:
// - In production (or when REQUIRE_DISTRIBUTED_QUEUE=true), events MUST be durably
//   persisted to Redis Streams (XADD) before returning acceptance; if Redis is
//   unavailable, fail closed with 503 Retry-After instead of volatile in-memory buffering.
// - A Redis Streams consumer group (XREADGROUP) drains persisted stream entries across
//   workers and ACKs only after MongoDB write + risk calculation succeed.
// - In non-production dev/test without REDIS_URL, falls back to local micro-batch queue.
const crypto = require('crypto');
const SecurityEvent = require('../models/SecurityEvent');
const ExamSession = require('../models/ExamSession');
const Exam = require('../models/Exam');
const securityEngine = require('./securityEngine');
const securityBus = require('./securityBus');
const redis = require('./redisClient');
const env = require('../config/env');

const FLUSH_INTERVAL_MS = 200;
const MAX_BATCH_SIZE = 200;
const MAX_QUEUE_DEPTH = 25000;
const REDIS_STREAM_KEY = 'examguard:stream:security_events';
const REDIS_GROUP = 'examguard-workers';
const CONSUMER_NAME = `w-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

const buffer = [];
let flushing = false;
let timer = null;
let streamTimer = null;
let streamGroupReady = false;
let streamReading = false;

const metrics = {
  enqueued: 0,
  processed: 0,
  retried: 0,
  failed: 0,
  batches: 0,
};

class QueueOverloadError extends Error {
  constructor() {
    super('Event ingestion queue is temporarily overloaded');
    this.status = 503;
    this.code = 'QUEUE_OVERLOAD';
  }
}

class DistributedQueueUnavailableError extends Error {
  constructor() {
    super('Distributed event queue (Redis) is unavailable; please retry');
    this.status = 503;
    this.code = 'DISTRIBUTED_QUEUE_UNAVAILABLE';
  }
}

function requiresDistributedQueue() {
  return env.nodeEnv === 'production' || process.env.REQUIRE_DISTRIBUTED_QUEUE === 'true';
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => {
    if (buffer.length > 0 && !flushing) flush();
  }, FLUSH_INTERVAL_MS);
  timer.unref?.();
}

async function ensureStreamConsumerGroup() {
  if (streamGroupReady || !redis.isReady()) return;
  try {
    await redis.cmd('XGROUP', 'CREATE', REDIS_STREAM_KEY, REDIS_GROUP, '0', 'MKSTREAM');
  } catch (e) {
    if (!String(e.message || '').includes('BUSYGROUP')) throw e;
  }
  streamGroupReady = true;
}

async function persistItemsBatch(batch) {
  const docs = batch.map((b) => ({
    examId: b.exam._id,
    sessionId: b.session._id,
    candidateId: b.session.candidateId,
    type: b.type,
    source: b.source,
    occurredAt: b.occurredAt,
    meta: b.meta,
    processedAt: new Date(),
  }));

  await SecurityEvent.insertMany(docs, { ordered: false });

  // Coalesce items by sessionId so N burst events trigger only 1 DB update / risk recompute
  const bySession = new Map();
  for (const item of batch) {
    const sid = String(item.session._id);
    if (!bySession.has(sid)) {
      bySession.set(sid, { exam: item.exam, session: item.session, latestAt: item.occurredAt, riskItems: [] });
    }
    const group = bySession.get(sid);
    if (item.occurredAt > group.latestAt) group.latestAt = item.occurredAt;
    if (item.type !== 'heartbeat' && item.type !== 'network_offline') group.riskItems.push(item);
  }

  const heartbeatBulkOps = [];
  const riskPromises = [];

  for (const group of bySession.values()) {
    if (group.riskItems.length === 0) {
      heartbeatBulkOps.push({
        updateOne: {
          filter: { _id: group.session._id },
          update: { $set: { lastActivityAt: group.latestAt } },
        },
      });
      securityBus.publish(group.exam.companyId, {
        type: 'heartbeat',
        examId: String(group.exam._id),
        sessionId: String(group.session._id),
        lastActivityAt: group.latestAt,
      });
    } else {
      riskPromises.push(
        securityEngine.recomputeSessionRisk({
          exam: group.exam,
          session: group.session,
          latestAt: group.latestAt,
        })
      );
    }
  }

  const work = [...riskPromises];
  if (heartbeatBulkOps.length > 0) {
    work.push(ExamSession.bulkWrite(heartbeatBulkOps, { ordered: false }));
  }
  await Promise.all(work);

  metrics.processed += batch.length;
  metrics.batches += 1;
}

async function enqueue({ exam, session, items }) {
  if (!items || !items.length) return { queued: 0, depth: buffer.length };

  // Production / distributed mode: Redis Stream persistence is mandatory before ack
  if (requiresDistributedQueue() || redis.isEnabled()) {
    if (!redis.isReady()) {
      throw new DistributedQueueUnavailableError();
    }
    try {
      await Promise.all(
        items.map((it) =>
          redis.cmd(
            'XADD', REDIS_STREAM_KEY, 'MAXLEN', '~', '100000', '*',
            'payload', JSON.stringify({
              examId: String(exam._id),
              companyId: String(exam.companyId),
              monitoring: exam.monitoring || {},
              sessionId: String(session._id),
              candidateId: String(session.candidateId),
              riskScore: session.riskScore || 0,
              peakRiskScore: session.peakRiskScore || 0,
              alertsCount: session.alertsCount || 0,
              type: it.type,
              source: it.source || 'browser',
              meta: it.meta || {},
              occurredAt: new Date(it.occurredAt || Date.now()).toISOString(),
            })
          )
        )
      );
      metrics.enqueued += items.length;
      return { queued: items.length, mode: 'redis_stream' };
    } catch (e) {
      console.error('[eventQueue] Redis XADD failed:', e.message);
      throw new DistributedQueueUnavailableError();
    }
  }

  // Local non-production mode (when REDIS_URL is not configured)
  if (buffer.length + items.length > MAX_QUEUE_DEPTH) {
    throw new QueueOverloadError();
  }
  ensureTimer();
  for (const it of items) {
    buffer.push({
      exam,
      session,
      type: it.type,
      source: it.source || 'browser',
      meta: it.meta || {},
      occurredAt: it.occurredAt || new Date(),
      attempts: 0,
    });
    metrics.enqueued += 1;
  }
  if (buffer.length >= MAX_BATCH_SIZE && !flushing) {
    setImmediate(flush);
  }
  return { queued: items.length, depth: buffer.length, mode: 'local_dev' };
}

async function pollRedisStreamOnce() {
  if (streamReading || !redis.isReady()) return;
  streamReading = true;
  try {
    await ensureStreamConsumerGroup();
    const reply = await redis.cmd(
      'XREADGROUP', 'GROUP', REDIS_GROUP, CONSUMER_NAME, 'COUNT', String(MAX_BATCH_SIZE), 'STREAMS', REDIS_STREAM_KEY, '>'
    );
    if (!Array.isArray(reply) || reply.length === 0) return;
    const entries = reply[0]?.[1];
    if (!Array.isArray(entries) || entries.length === 0) return;

    const ackIds = [];
    const batch = [];
    for (const [id, fields] of entries) {
      let payloadStr = null;
      for (let i = 0; i < (fields || []).length; i += 2) {
        if (fields[i] === 'payload') { payloadStr = fields[i + 1]; break; }
      }
      if (!payloadStr) { ackIds.push(id); continue; }
      try {
        const p = JSON.parse(payloadStr);
        batch.push({
          exam: { _id: p.examId, companyId: p.companyId, monitoring: p.monitoring },
          session: { _id: p.sessionId, candidateId: p.candidateId, riskScore: p.riskScore, peakRiskScore: p.peakRiskScore, alertsCount: p.alertsCount },
          type: p.type,
          source: p.source,
          meta: p.meta,
          occurredAt: new Date(p.occurredAt),
        });
        ackIds.push(id);
      } catch {
        ackIds.push(id);
      }
    }
    if (batch.length > 0) {
      await persistItemsBatch(batch);
    }
    if (ackIds.length > 0) {
      await redis.cmd('XACK', REDIS_STREAM_KEY, REDIS_GROUP, ...ackIds);
    }
  } catch (e) {
    console.error('[eventQueue:redis] consumer error:', e.message);
  } finally {
    streamReading = false;
  }
}

function startStreamConsumer() {
  if (!redis.isEnabled() || streamTimer) return;
  streamTimer = setInterval(() => {
    pollRedisStreamOnce();
  }, FLUSH_INTERVAL_MS);
  streamTimer.unref?.();
}

async function flush() {
  if (flushing || buffer.length === 0) return;
  flushing = true;
  const batch = buffer.splice(0, MAX_BATCH_SIZE);
  try {
    await persistItemsBatch(batch);
  } catch (err) {
    console.error('[eventQueue] batch flush failed:', err.message);
    for (const item of batch) {
      if (item.attempts < 3) {
        item.attempts += 1;
        buffer.push(item);
        metrics.retried += 1;
      } else {
        metrics.failed += 1;
      }
    }
  } finally {
    flushing = false;
    if (buffer.length > 0) {
      setTimeout(flush, 50).unref?.();
    }
  }
}

async function drain() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (streamTimer) {
    clearInterval(streamTimer);
    streamTimer = null;
  }
  while (buffer.length > 0 || flushing) {
    if (!flushing) await flush();
    else await new Promise((r) => setTimeout(r, 25));
  }
}

function stats() {
  return {
    depth: buffer.length,
    maxDepth: MAX_QUEUE_DEPTH,
    mode: requiresDistributedQueue() || redis.isEnabled() ? 'redis_stream' : 'local_dev',
    ...metrics,
  };
}

module.exports = {
  enqueue,
  flush,
  drain,
  stats,
  startStreamConsumer,
  pollRedisStreamOnce,
  requiresDistributedQueue,
  QueueOverloadError,
  DistributedQueueUnavailableError,
  Exam,
};
