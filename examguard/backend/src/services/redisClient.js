// Zero-dependency lightweight Redis RESP2 client (command + pub/sub) with automatic
// reconnect and graceful fallback when REDIS_URL is not configured or unavailable.
const net = require('net');
const tls = require('tls');
const EventEmitter = require('events');

function encodeCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const s = String(arg);
    out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  }
  return out;
}

class RespParser {
  constructor(onReply) {
    this.buf = Buffer.alloc(0);
    this.onReply = onReply;
  }
  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const parsed = this.tryParse(0);
      if (!parsed) break;
      this.buf = this.buf.subarray(parsed.next);
      this.onReply(parsed.value, parsed.isError);
    }
  }
  readLine(offset) {
    const idx = this.buf.indexOf('\r\n', offset);
    if (idx === -1) return null;
    return { line: this.buf.toString('utf8', offset, idx), next: idx + 2 };
  }
  tryParse(offset) {
    if (offset >= this.buf.length) return null;
    const prefix = String.fromCharCode(this.buf[offset]);
    if (prefix === '+' || prefix === '-' || prefix === ':') {
      const r = this.readLine(offset + 1);
      if (!r) return null;
      if (prefix === ':') return { value: Number(r.line), next: r.next };
      return { value: r.line, next: r.next, isError: prefix === '-' };
    }
    if (prefix === '$') {
      const r = this.readLine(offset + 1);
      if (!r) return null;
      const len = Number(r.line);
      if (len === -1) return { value: null, next: r.next };
      if (this.buf.length < r.next + len + 2) return null;
      const val = this.buf.toString('utf8', r.next, r.next + len);
      return { value: val, next: r.next + len + 2 };
    }
    if (prefix === '*') {
      const r = this.readLine(offset + 1);
      if (!r) return null;
      const count = Number(r.line);
      if (count === -1) return { value: null, next: r.next };
      const items = [];
      let pos = r.next;
      for (let i = 0; i < count; i++) {
        const item = this.tryParse(pos);
        if (!item) return null;
        items.push(item.value);
        pos = item.next;
      }
      return { value: items, next: pos };
    }
    return null;
  }
}

class RedisConnection extends EventEmitter {
  constructor(urlStr, { subscriber = false } = {}) {
    super();
    this.urlStr = urlStr;
    this.subscriber = subscriber;
    this.socket = null;
    this.ready = false;
    this.closed = false;
    this.queue = [];
    this.channels = new Set();
    this.retryMs = 500;
    this.parser = new RespParser((val, isError) => this.handleReply(val, isError));
    this.connect();
  }

  connect() {
    if (this.closed || !this.urlStr) return;
    const u = new URL(this.urlStr);
    const port = Number(u.port || (u.protocol === 'rediss:' ? 6380 : 6379));
    const host = u.hostname || '127.0.0.1';
    const useTls = u.protocol === 'rediss:';
    const sock = useTls
      ? tls.connect({ host, port, servername: host })
      : net.createConnection({ host, port });

    this.socket = sock;
    sock.setNoDelay(true);
    sock.on('connect', async () => {
      this.retryMs = 500;
      try {
        if (u.password) {
          await this.rawSend(u.username ? ['AUTH', u.username, u.password] : ['AUTH', u.password]);
        }
        if (u.pathname && u.pathname.length > 1) {
          const db = Number(u.pathname.slice(1));
          if (Number.isInteger(db) && db > 0) await this.rawSend(['SELECT', db]);
        }
        this.ready = true;
        if (this.subscriber && this.channels.size > 0) {
          for (const ch of this.channels) sock.write(encodeCommand(['SUBSCRIBE', ch]));
        }
        this.emit('ready');
      } catch (e) {
        this.emit('error', e);
      }
    });
    sock.on('data', (chunk) => this.parser.feed(chunk));
    sock.on('error', (err) => this.emit('error', err));
    sock.on('close', () => {
      this.ready = false;
      while (this.queue.length) {
        const item = this.queue.shift();
        item.reject(new Error('Redis connection closed'));
      }
      if (!this.closed) {
        setTimeout(() => this.connect(), this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, 10000);
      }
    });
  }

  rawSend(args) {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) return reject(new Error('Redis socket not connected'));
      this.queue.push({ resolve, reject });
      this.socket.write(encodeCommand(args));
    });
  }

  cmd(...args) {
    if (!this.ready) return Promise.reject(new Error('Redis not ready'));
    return this.rawSend(args);
  }

  subscribe(channel) {
    this.channels.add(channel);
    if (this.ready && this.socket && !this.socket.destroyed) {
      this.socket.write(encodeCommand(['SUBSCRIBE', channel]));
    }
  }

  handleReply(val, isError) {
    if (this.subscriber && Array.isArray(val) && val[0] === 'message') {
      this.emit('message', val[1], val[2]);
      return;
    }
    const pending = this.queue.shift();
    if (!pending) return;
    if (isError) pending.reject(new Error(String(val)));
    else pending.resolve(val);
  }

  close() {
    this.closed = true;
    this.ready = false;
    try { this.socket?.end(); this.socket?.destroy(); } catch { /* ignore */ }
  }
}

let cmdClient = null;
let subClient = null;
const enabled = Boolean(process.env.REDIS_URL);

if (enabled) {
  cmdClient = new RedisConnection(process.env.REDIS_URL);
  subClient = new RedisConnection(process.env.REDIS_URL, { subscriber: true });
  cmdClient.on('error', (e) => console.warn('[redis:cmd]', e.message));
  subClient.on('error', (e) => console.warn('[redis:sub]', e.message));
}

module.exports = {
  isEnabled: () => enabled,
  isReady: () => Boolean(cmdClient?.ready),
  cmd: (...args) => (cmdClient ? cmdClient.cmd(...args) : Promise.reject(new Error('Redis disabled'))),
  setNxPx: async (key, value, ttlMs) => {
    const res = await cmdClient.cmd('SET', key, value, 'PX', ttlMs, 'NX');
    return res === 'OK';
  },
  onMessage: (fn) => { if (subClient) subClient.on('message', fn); },
  subscribe: (ch) => { if (subClient) subClient.subscribe(ch); },
  ping: async () => (cmdClient?.ready ? (await cmdClient.cmd('PING')) === 'PONG' : false),
  close: () => { cmdClient?.close(); subClient?.close(); },
};
