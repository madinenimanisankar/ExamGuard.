const mongoose = require('mongoose');
const { Schema } = mongoose;

const sessionSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    registrationId: { type: Schema.Types.ObjectId, ref: 'Registration', required: true },
    startedAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    status: { type: String, enum: ['active', 'submitted', 'expired'], default: 'active' },
    submittedAt: { type: Date, default: null },
    terminatedByProctor: { type: Boolean, default: false },
    terminationReason: { type: String, default: '', maxlength: 300 },
    lastActivityAt: { type: Date, default: null },
    clientLockId: { type: String, default: null },
    agentStatus: { type: String, enum: ['not_connected', 'active', 'stale'], default: 'not_connected' },
    agentLastSeenAt: { type: Date, default: null },
    agentHostInfo: { type: Schema.Types.Mixed, default: null },
    agentInstanceId: { type: String, default: '' },
    agentSequenceLast: { type: Number, default: 0 },
    agentLastVersion: { type: String, default: '' },
    monitoringInterruptedCount: { type: Number, default: 0 },
    lastMonitoringInterruptionAt: { type: Date, default: null },
    seenEventIds: { type: [String], default: [] },
    seenSyncKeys: { type: [String], default: [] },
    lastEventHash: { type: String, default: 'GENESIS' },
    forensicSeq: { type: Number, default: 0 },
    currentSection: { type: Number, default: 0 },
    sectionStartedAt: { type: Map, of: Date, default: () => ({}) },
    riskScore: { type: Number, default: 0 },
    peakRiskScore: { type: Number, default: 0 },
    remoteAssistanceRisk: { type: Number, default: 0 },
    remoteAssistanceLevel: {
      type: String,
      enum: ['low', 'moderate', 'elevated', 'high', 'critical'],
      default: 'low',
    },
    alertsCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

sessionSchema.index({ examId: 1, candidateId: 1 }, { unique: true });
sessionSchema.index({ candidateId: 1 });
sessionSchema.index({ examId: 1, status: 1 });
sessionSchema.index({ status: 1, endsAt: 1 });
sessionSchema.index({ startedAt: -1 });

module.exports = mongoose.model('ExamSession', sessionSchema);
