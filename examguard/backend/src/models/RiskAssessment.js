const mongoose = require('mongoose');
const { Schema } = mongoose;

const riskAssessmentSchema = new Schema(
  {
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true, index: true },
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    previousScore: { type: Number, default: 0 },
    newScore: { type: Number, required: true, min: 0, max: 100 },
    level: { type: String, enum: ['low', 'moderate', 'elevated', 'high', 'critical'], required: true },
    confidence: { type: Number, default: 0.75, min: 0, max: 1 },
    contributingEvidence: { type: [String], default: [] },
    signalWeights: { type: Schema.Types.Mixed, default: {} },
    explanation: { type: String, default: '' },
    assessedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

riskAssessmentSchema.index({ sessionId: 1, assessedAt: -1 });

module.exports = mongoose.model('RiskAssessment', riskAssessmentSchema);
