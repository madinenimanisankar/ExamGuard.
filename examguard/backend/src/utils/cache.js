// Multi-worker safe TTL cache: supports local worker Map + cluster IPC / Redis invalidation.
const cluster = require('cluster');
const redis = require('../services/redisClient');

const store = new Map();
const INVALIDATE_CHANNEL = 'examguard:cache:inv';

if (redis.isEnabled()) {
  redis.subscribe(INVALIDATE_CHANNEL);
  redis.onMessage((ch, msg) => {
    if (ch !== INVALIDATE_CHANNEL) return;
    try {
      const { kind, key } = JSON.parse(msg);
      if (kind === 'del') store.delete(key);
      else if (kind === 'prefix') delPrefixLocal(key);
    } catch { /* ignore */ }
  });
}

if (cluster.isWorker) {
  process.on('message', (msg) => {
    if (!msg || msg.__bus !== 'cache') return;
    if (msg.kind === 'del') store.delete(msg.key);
    else if (msg.kind === 'prefix') delPrefixLocal(msg.key);
  });
}

function delPrefixLocal(prefix) {
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
}

function broadcastInvalidation(kind, key) {
  if (redis.isReady()) {
    redis.cmd('PUBLISH', INVALIDATE_CHANNEL, JSON.stringify({ kind, key })).catch(() => {});
  } else if (cluster.isWorker && process.send) {
    try { process.send({ __bus: 'cache', kind, key }); } catch { /* ignore */ }
  }
}

function get(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

function set(key, value, ttlMs = 15000) {
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (store.size > 10000) {
    const firstKey = store.keys().next().value;
    if (firstKey !== undefined) store.delete(firstKey);
  }
  return value;
}

function del(key) {
  store.delete(key);
  broadcastInvalidation('del', key);
}

function delPrefix(prefix) {
  delPrefixLocal(prefix);
  broadcastInvalidation('prefix', prefix);
}

module.exports = { get, set, del, delPrefix };
