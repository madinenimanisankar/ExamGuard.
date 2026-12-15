const mongoose = require('mongoose');
const { Schema } = mongoose;

const candidateSkillReportSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    overallScore: { type: Number, default: 0 },
    maxScore: { type: Number, default: 0 },
    accuracyPct: { type: Number, default: 0 },
    avgSecondsPerQuestion: { type: Number, default: 0 },
    topicBreakdown: {
      type: [
        {
          topic: String,
          attempted: Number,
          earned: Number,
          possible: Number,
          accuracyPct: Number,
        },
      ],
      default: [],
    },
    difficultyBreakdown: {
      type: Schema.Types.Mixed,
      default: {},
    },
    codingSummary: {
      attempted: { type: Number, default: 0 },
      evaluated: { type: Number, default: 0 },
      earned: { type: Number, default: 0 },
      possible: { type: Number, default: 0 },
    },
    skillLevel: { type: String, default: 'Developing' },
    strengths: { type: [String], default: [] },
    improvements: { type: [String], default: [] },
    criteriaMatched: { type: [String], default: [] },
    explanation: { type: String, default: '' },
  },
  { timestamps: true }
);

candidateSkillReportSchema.index({ sessionId: 1 }, { unique: true });
candidateSkillReportSchema.index({ companyId: 1, examId: 1 });

module.exports = mongoose.model('CandidateSkillReport', candidateSkillReportSchema);
