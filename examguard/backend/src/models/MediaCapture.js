const mongoose = require('mongoose');
const { Schema } = mongoose;

const mediaCaptureSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['snapshot', 'video', 'audio'], required: true },
    mimeType: { type: String, required: true, maxlength: 80 },
    trigger: { type: String, default: 'periodic', maxlength: 60 },
    storageProvider: { type: String, enum: ['mongodb', 's3'], default: 'mongodb' },
    dataUrl: { type: String, default: '', maxlength: 750000 },
    objectKey: { type: String, default: '', maxlength: 500 },
    objectUrl: { type: String, default: '', maxlength: 1000 },
    capturedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

mediaCaptureSchema.index({ sessionId: 1, capturedAt: -1 });
mediaCaptureSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('MediaCapture', mediaCaptureSchema);
