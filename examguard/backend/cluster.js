if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '16';
}
// Multi-worker Node Cluster entrypoint for vertical scaling across all CPU cores,
// cross-worker IPC routing (SSE Pub/Sub + cache invalidation), and crash auto-recovery.
const cluster = require('cluster');
const os = require('os');

const workersCount = Math.max(
  1,
  parseInt(process.env.WEB_CONCURRENCY || String(os.cpus().length), 10)
);

if (cluster.isPrimary) {
  let shuttingDown = false;
  console.log(`[cluster] Primary ${process.pid} starting ${workersCount} worker(s)`);

  const spawnWorker = () => {
    const w = cluster.fork();
    w.on('message', (msg) => {
      if (!msg || !msg.__bus) return;
      // Relay security SSE events and cache invalidations to all sibling workers
      for (const id of Object.keys(cluster.workers)) {
        const peer = cluster.workers[id];
        if (!peer || peer.id === w.id) continue;
        if (msg.__bus === 'security' || msg.__bus === 'cache') {
          try { peer.send(msg); } catch { /* ignore */ }
        }
      }
    });
    return w;
  };

  for (let i = 0; i < workersCount; i++) spawnWorker();

  cluster.on('exit', (worker, code, signal) => {
    if (shuttingDown) return;
    console.warn(`[cluster] Worker ${worker.process.pid} exited (code=${code}, signal=${signal}); respawning...`);
    setTimeout(spawnWorker, 250);
  });

  const stopAll = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[cluster] ${sig} received — gracefully stopping workers...`);
    for (const id of Object.keys(cluster.workers)) {
      cluster.workers[id]?.process.kill(sig);
    }
    setTimeout(() => process.exit(0), 16000).unref();
  };

  process.on('SIGTERM', () => stopAll('SIGTERM'));
  process.on('SIGINT', () => stopAll('SIGINT'));
} else {
  require('./server');
}
