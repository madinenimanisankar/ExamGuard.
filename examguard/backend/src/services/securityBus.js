// In-process pub/sub bus for real-time SSE updates to HR monitoring consoles.
const EventEmitter = require('events');

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

function publish(companyId, payload) {
  if (!companyId) return;
  emitter.emit(`company:${String(companyId)}`, {
    ...payload,
    ts: Date.now(),
  });
}

function subscribe(companyId, listener) {
  const channel = `company:${String(companyId)}`;
  emitter.on(channel, listener);
  return () => emitter.off(channel, listener);
}

module.exports = { publish, subscribe };
