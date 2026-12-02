// Lightweight in-memory TTL cache for hot, rarely-mutated metadata (users, companies, exam rules).
const store = new Map();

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
  if (store.size > 5000) {
    // Evict oldest entry to keep memory bounded
    const firstKey = store.keys().next().value;
    if (firstKey !== undefined) store.delete(firstKey);
  }
  return value;
}

function del(key) {
  store.delete(key);
}

function delPrefix(prefix) {
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
}

module.exports = { get, set, del, delPrefix };
