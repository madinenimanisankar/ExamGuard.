const mongoose = require('mongoose');
const { Schema } = mongoose;

const aiInvestigationSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    providerUsed: { type: String, default: 'deterministic_copilot' },
    incidentTitle: { type: String, required: true, maxlength: 200 },
    summary: { type: String, required: true },
    aiAssessment: { type: String, required: true },
    observedFacts: { type: [String], default: [] },
    correlatedSignals: {
      type: [
        {
          windowStart: Date,
          windowEnd: Date,
          signalTypes: [String],
          sources: [String],
          reason: String,
        },
      ],
      default: [],
    },
    contradictions: { type: [String], default: [] },
    riskBreakdown: { type: Schema.Types.Mixed, default: {} },
    confidence: { type: Number, min: 0, max: 100, default: 50 },
    confidenceExplanation: { type: String, default: '' },
    recommendedActions: { type: [String], default: [] },
    outcome: {
      status: {
        type: String,
        enum: [
          'pending_review',
          'confirmed_violation',
          'inconclusive',
          'false_positive',
          'technical_issue',
          'requires_further_investigation',
        ],
        default: 'pending_review',
      },
      note: { type: String, default: '' },
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      decidedByEmail: { type: String, default: '' },
      decidedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

aiInvestigationSchema.index({ companyId: 1, createdAt: -1 });
aiInvestigationSchema.index({ sessionId: 1 }, { unique: true });

module.exports = mongoose.model('AIInvestigation', aiInvestigationSchema);
