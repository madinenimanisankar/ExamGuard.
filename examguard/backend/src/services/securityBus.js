// Cross-worker & cross-instance pub/sub bus for real-time SSE updates.
// Routes through Redis Pub/Sub when REDIS_URL is set, or Node Cluster IPC across
// local workers when running under cluster.js, plus local EventEmitter delivery.
const EventEmitter = require('events');
const cluster = require('cluster');
const redis = require('./redisClient');

const emitter = new EventEmitter();
emitter.setMaxListeners(5000);

const REDIS_CHANNEL = 'examguard:security:events';

function emitLocal(channelKey, payload) {
  if (!channelKey) return;
  emitter.emit(String(channelKey), payload);
}

if (redis.isEnabled()) {
  redis.subscribe(REDIS_CHANNEL);
  redis.onMessage((ch, raw) => {
    if (ch !== REDIS_CHANNEL) return;
    try {
      const msg = JSON.parse(raw);
      const key = msg.channelKey || (msg.companyId ? `company:${String(msg.companyId)}` : null);
      emitLocal(key, msg.payload);
    } catch { /* ignore */ }
  });
}

if (cluster.isWorker) {
  process.on('message', (msg) => {
    if (msg && msg.__bus === 'security') {
      const key = msg.channelKey || (msg.companyId ? `company:${String(msg.companyId)}` : null);
      emitLocal(key, msg.payload);
    }
  });
}

function publishChannel(channelKey, payload) {
  if (!channelKey) return;
  const full = { ...payload, ts: payload.ts || Date.now() };
  if (redis.isReady()) {
    // Redis Pub/Sub fans out to every node (including this worker via subscription)
    redis.cmd('PUBLISH', REDIS_CHANNEL, JSON.stringify({ channelKey: String(channelKey), payload: full }))
      .catch(() => emitLocal(channelKey, full));
    return;
  }
  emitLocal(channelKey, full);
  if (cluster.isWorker && process.send) {
    try { process.send({ __bus: 'security', channelKey: String(channelKey), payload: full }); } catch { /* ignore */ }
  }
}

function publish(companyId, payload) {
  if (!companyId) return;
  publishChannel(`company:${String(companyId)}`, payload);
}

function subscribe(companyId, listener) {
  const channel = `company:${String(companyId)}`;
  emitter.on(channel, listener);
  return () => emitter.off(channel, listener);
}

function publishSession(sessionId, payload) {
  if (!sessionId) return;
  publishChannel(`session:${String(sessionId)}`, payload);
}

function subscribeSession(sessionId, listener) {
  const channel = `session:${String(sessionId)}`;
  emitter.on(channel, listener);
  return () => emitter.off(channel, listener);
}

function subscriberCount() {
  return emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);
}

module.exports = { publish, subscribe, publishSession, subscribeSession, subscriberCount };
