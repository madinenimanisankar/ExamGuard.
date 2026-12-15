const mongoose = require('mongoose');
const { Schema } = mongoose;

const collusionAlertSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    analysisType: { type: String, enum: ['code_similarity', 'mcq_pattern', 'timing_cluster', 'combined'], default: 'combined' },
    candidateIds: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
    candidateLabels: { type: [String], default: [] },
    sessionIds: { type: [Schema.Types.ObjectId], ref: 'ExamSession', default: [] },
    questionId: { type: Schema.Types.ObjectId, ref: 'Question', default: null },
    similarityScore: { type: Number, min: 0, max: 100, required: true },
    matchingEvidence: { type: [String], default: [] },
    comparisonTimeline: { type: [String], default: [] },
    limitations: {
      type: String,
      default: 'Algorithmic code or answer similarity alone is not proof of collusion; standard boilerplate solutions can naturally resemble each other.',
    },
    status: {
      type: String,
      enum: ['new', 'under_review', 'confirmed_violation', 'inconclusive', 'false_positive'],
      default: 'new',
    },
    reviewNote: { type: String, default: '' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

collusionAlertSchema.index({ companyId: 1, examId: 1, similarityScore: -1 });

module.exports = mongoose.model('CollusionAlert', collusionAlertSchema);
