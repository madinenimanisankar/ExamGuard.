// Builds strictly factual, redacted evidence lists separated from inferences.
function buildEvidenceSummary({ session, exam, sortedEvents = [], remoteDetections = [], submissions = [] }) {
  const observedFacts = [];

  const counts = {};
  const sources = new Set();
  for (const ev of sortedEvents) {
    counts[ev.type] = (counts[ev.type] || 0) + 1;
    if (ev.source) sources.add(ev.source);
  }

  if (sortedEvents.length === 0 && remoteDetections.length === 0) {
    observedFacts.push('Zero suspicious browser, media, or remote-access events were recorded in this session.');
  } else {
    for (const [type, count] of Object.entries(counts)) {
      observedFacts.push(`${count}x "${type}" event(s) recorded during session.`);
    }
  }

  for (const det of remoteDetections) {
    observedFacts.push(
      `RemoteGuard detected ${det.application} (${det.processName || 'process'}) at stage "${det.sessionStage}" (risk ${det.riskScore}/100, confirmed=${Boolean(det.confirmedSession)}).`
    );
  }

  const submittedCount = submissions.filter((s) => s.status !== 'saved').length;
  observedFacts.push(
    `Candidate answered/submitted ${submittedCount} of ${submissions.length} tracked submission items under exam "${exam?.title || 'Unknown'}".`
  );

  // Redacted payload safe for optional external AI APIs (no emails, tokens, passwords, or IPs).
  const redactedPayload = {
    examTitle: exam?.title || 'Assessment',
    sessionStatus: session?.status || 'active',
    browserRiskScore: session?.riskScore || 0,
    remoteAssistanceRisk: session?.remoteAssistanceRisk || 0,
    eventCounts: counts,
    sources: [...sources],
    remoteDetections: remoteDetections.map((d) => ({
      application: d.application,
      stage: d.sessionStage,
      confirmedSession: Boolean(d.confirmedSession),
      methods: d.detectionMethods || [],
      riskScore: d.riskScore || 0,
    })),
    observedFacts,
  };

  return { observedFacts, sources: [...sources], redactedPayload };
}

module.exports = { buildEvidenceSummary };
