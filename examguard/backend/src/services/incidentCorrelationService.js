// Correlates independent browser, RemoteGuard, companion-agent, extension, webcam/audio,
// and submission events within short sliding windows to distinguish isolated glitches
// from multi-source suspicious clusters.
const CLUSTER_WINDOW_MS = 120 * 1000;

function correlateSessionIncidents({ events = [], remoteDetections = [], alerts = [] }) {
  const sorted = [...events]
    .filter((e) => e && e.type !== 'heartbeat')
    .sort((a, b) => new Date(a.occurredAt || a.createdAt) - new Date(b.occurredAt || b.createdAt));

  const clusters = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const startTs = new Date(sorted[i].occurredAt || sorted[i].createdAt).getTime();
    const bucket = [sorted[i]];
    let j = i + 1;
    while (j < sorted.length) {
      const nextTs = new Date(sorted[j].occurredAt || sorted[j].createdAt).getTime();
      if (nextTs - startTs <= CLUSTER_WINDOW_MS) {
        bucket.push(sorted[j]);
        j += 1;
      } else {
        break;
      }
    }
    const sources = [...new Set(bucket.map((b) => b.source).filter(Boolean))];
    const types = [...new Set(bucket.map((b) => b.type).filter(Boolean))];
    if (bucket.length >= 2 && (sources.length >= 2 || types.length >= 2)) {
      clusters.push({
        windowStart: new Date(startTs),
        windowEnd: new Date(new Date(bucket[bucket.length - 1].occurredAt || bucket[bucket.length - 1].createdAt).getTime()),
        signalTypes: types,
        sources,
        reason: `${bucket.length} signals (${types.join(', ')}) across ${sources.join(' + ')} within 2 minutes`,
      });
      i = j - 1;
    }
  }

  const contradictions = [];
  const hasRemoteConfirmed = remoteDetections.some((d) => d.confirmedSession);
  const hasInstalledOnly = remoteDetections.length > 0 && remoteDetections.every((d) => d.sessionStage === 'installed');
  const hasNetworkOffline = sorted.some((e) => e.type === 'network_offline');
  const hasAgentInterrupted = sorted.some((e) => e.type === 'monitoring_interrupted' || e.type === 'agent_disconnected');

  if (hasInstalledOnly) {
    contradictions.push('Remote software appears installed/inactive without an active session or network socket.');
  }
  if (hasNetworkOffline && hasAgentInterrupted) {
    contradictions.push('Agent heartbeat loss coincided with candidate browser network_offline event (consistent with connectivity drop).');
  }
  if (sorted.length === 1 && !hasRemoteConfirmed && alerts.length === 0) {
    contradictions.push('Only a single isolated signal was recorded during the entire exam; insufficient on its own to infer misconduct.');
  }

  return { clusters, contradictions, sortedEvents: sorted };
}

module.exports = { correlateSessionIncidents, CLUSTER_WINDOW_MS };
