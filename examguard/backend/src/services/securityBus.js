// Cross-worker & cross-instance pub/sub bus for real-time SSE updates.
// Routes through Redis Pub/Sub when REDIS_URL is set, or Node Cluster IPC across
// local workers when running under cluster.js, plus local EventEmitter delivery.
const EventEmitter = require('events');
const cluster = require('cluster');
const redis = require('./redisClient');

const emitter = new EventEmitter();
emitter.setMaxListeners(5000);

const REDIS_CHANNEL = 'examguard:security:events';

function emitLocal(companyId, payload) {
  if (!companyId) return;
  emitter.emit(`company:${String(companyId)}`, payload);
}

if (redis.isEnabled()) {
  redis.subscribe(REDIS_CHANNEL);
  redis.onMessage((ch, raw) => {
    if (ch !== REDIS_CHANNEL) return;
    try {
      const msg = JSON.parse(raw);
      emitLocal(msg.companyId, msg.payload);
    } catch { /* ignore */ }
  });
}

if (cluster.isWorker) {
  process.on('message', (msg) => {
    if (msg && msg.__bus === 'security') {
      emitLocal(msg.companyId, msg.payload);
    }
  });
}

function publish(companyId, payload) {
  if (!companyId) return;
  const full = { ...payload, ts: payload.ts || Date.now() };
  if (redis.isReady()) {
    // Redis Pub/Sub fans out to every node (including this worker via subscription)
    redis.cmd('PUBLISH', REDIS_CHANNEL, JSON.stringify({ companyId: String(companyId), payload: full }))
      .catch(() => emitLocal(companyId, full));
    return;
  }
  emitLocal(companyId, full);
  if (cluster.isWorker && process.send) {
    try { process.send({ __bus: 'security', companyId: String(companyId), payload: full }); } catch { /* ignore */ }
  }
}

function subscribe(companyId, listener) {
  const channel = `company:${String(companyId)}`;
  emitter.on(channel, listener);
  return () => emitter.off(channel, listener);
}

function subscriberCount() {
  return emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);
}

module.exports = { publish, subscribe, subscriberCount };
