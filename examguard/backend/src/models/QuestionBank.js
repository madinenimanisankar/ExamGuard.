const mongoose = require('mongoose');
const { Schema } = mongoose;
const { QUESTION_TYPES } = require('./Exam');

const questionBankSchema = new Schema(
  {
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: QUESTION_TYPES, required: true },
    text: { type: String, required: true, trim: true },
    marks: { type: Number, required: true, min: 1, max: 100 },
    negativeMarks: { type: Number, default: 0, min: 0 },
    options: { type: [String], default: undefined },
    correctIndex: { type: Number, default: undefined },
    problem: {
      statement: String,
      inputFormat: String,
      outputFormat: String,
      constraints: String,
      examples: [{ input: String, output: String }],
      languages: [String],
      timeLimitSeconds: { type: Number, default: 5 },
    },
    testCases: [{ input: String, output: String, hidden: { type: Boolean, default: true } }],
    modelAnswer: { type: String, default: undefined },
    tags: { type: [String], default: [], index: true },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  },
  { timestamps: true }
);

questionBankSchema.index({ companyId: 1, type: 1 });
questionBankSchema.index({ companyId: 1, tags: 1 });

module.exports = mongoose.model('QuestionBank', questionBankSchema);
