const mongoose = require('mongoose');
const { Schema } = mongoose;

const browserExtensionHeartbeatSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    extensionVersion: { type: String, default: '2.0.0', maxlength: 40 },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

browserExtensionHeartbeatSchema.index({ sessionId: 1 }, { unique: true });
browserExtensionHeartbeatSchema.index({ lastSeenAt: 1 }, { expireAfterSeconds: 30 * 86400 });

module.exports = mongoose.model('BrowserExtensionHeartbeat', browserExtensionHeartbeatSchema);
