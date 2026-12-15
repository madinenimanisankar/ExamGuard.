// Computes transparent confidence (0-100), risk breakdown, and HR investigation guidance.
function explainSessionRisk({ session, sortedEvents = [], remoteDetections = [], clusters = [], contradictions = [] }) {
  const browserRisk = Number(session?.riskScore || 0);
  const remoteRisk = Number(session?.remoteAssistanceRisk || 0);
  const combinedRisk = Math.min(100, Math.max(browserRisk, remoteRisk));

  const distinctSources = new Set([
    ...sortedEvents.map((e) => e.source).filter(Boolean),
    ...remoteDetections.map(() => 'agent'),
  ]);

  let confidence = 25;
  if (remoteDetections.some((d) => d.confirmedSession)) confidence = 92;
  else if (clusters.length >= 2 && distinctSources.size >= 2) confidence = 84;
  else if (remoteRisk >= 40 || browserRisk >= 70) confidence = 74;
  else if (sortedEvents.length >= 2) confidence = 58;
  else if (sortedEvents.length === 1) confidence = 35;

  if (contradictions.length > 0 && !remoteDetections.some((d) => d.confirmedSession)) {
    confidence = Math.max(20, confidence - 12);
  }

  const confidenceExplanation =
    distinctSources.size >= 2
      ? `Confidence ${confidence}/100: corroborated across ${distinctSources.size} independent telemetry source(s) (${[...distinctSources].join(', ')})${clusters.length ? ` with ${clusters.length} time-correlated cluster(s)` : ''}.`
      : `Confidence ${confidence}/100: single-source or low-density telemetry (${[...distinctSources].join(', ') || 'none'}).`;

  const recommendedActions = [];
  if (remoteDetections.some((d) => d.confirmedSession || d.riskScore >= 40)) {
    recommendedActions.push('Inspect RemoteGuard process, socket, and window evidence in Digital Forensics.');
    recommendedActions.push('Cross-check webcam snapshots/audio clips around the RemoteGuard incident timestamp.');
  }
  if (sortedEvents.some((e) => ['face_missing', 'multiple_faces', 'audio_activity', 'camera_obscured'].includes(e.type))) {
    recommendedActions.push('Review saved webcam snapshots and short audio/video clips before making an HR determination.');
  }
  if (contradictions.length > 0) {
    recommendedActions.push('Verify candidate connectivity/technical logs before attributing intent.');
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push('No escalation required; mark as Inconclusive or False Positive if routine.');
  }

  return {
    confidence,
    confidenceExplanation,
    recommendedActions,
    riskBreakdown: {
      browserRiskScore: browserRisk,
      remoteAssistanceRisk: remoteRisk,
      effectiveMaxRisk: combinedRisk,
      clusterCount: clusters.length,
      independentSourceCount: distinctSources.size,
    },
  };
}

module.exports = { explainSessionRisk };
