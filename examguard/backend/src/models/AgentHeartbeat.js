const mongoose = require('mongoose');
const { Schema } = mongoose;

const agentHeartbeatSchema = new Schema(
  {
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true, index: true },
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    instanceId: { type: String, default: '', maxlength: 80 },
    agentVersion: { type: String, default: '2.0.0', maxlength: 32 },
    registryVersion: { type: String, default: '', maxlength: 32 },
    platform: { type: String, default: 'unknown', maxlength: 32 },
    arch: { type: String, default: 'unknown', maxlength: 16 },
    hostnameHash: { type: String, default: '', maxlength: 64 },
    status: {
      type: String,
      enum: ['healthy', 'restarted', 'monitoring_interrupted', 'recovered'],
      default: 'healthy',
    },
    lastSeq: { type: Number, default: 0 },
    clockSkewMs: { type: Number, default: 0 },
    pendingQueueCount: { type: Number, default: 0 },
    detail: { type: String, default: '', maxlength: 300 },
    observedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 30 * 86400000), index: { expireAfterSeconds: 0 } },
  },
  { timestamps: true }
);

agentHeartbeatSchema.index({ sessionId: 1, observedAt: -1 });

module.exports = mongoose.model('AgentHeartbeat', agentHeartbeatSchema);
