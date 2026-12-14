const mongoose = require('mongoose');
const { Schema } = mongoose;

const remoteAccessDetectionSchema = new Schema(
  {
    examId: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'ExamSession', required: true, index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    appId: { type: String, required: true, maxlength: 120 },
    application: { type: String, required: true, maxlength: 160 },
    category: { type: String, default: 'remote_desktop', maxlength: 60 },
    processName: { type: String, default: '', maxlength: 180 },
    processIdentity: {
      pid: Number,
      ppid: Number,
      parentName: String,
      originalFilename: String,
      productName: String,
      executablePath: String,
      signerSubject: String,
      signerStatus: String,
    },
    sessionStage: {
      type: String,
      enum: ['installed', 'running', 'network_active', 'session_suspected', 'session_confirmed'],
      default: 'running',
    },
    confirmedSession: { type: Boolean, default: false, index: true },
    detectionMethods: { type: [String], default: [] },
    networkConnections: {
      type: [
        {
          protocol: String,
          localAddress: String,
          remoteAddress: String,
          port: Number,
          state: String,
          observedAt: Date,
        },
      ],
      default: [],
    },
    agentHealth: {
      type: String,
      enum: ['healthy', 'interrupted', 'restarted', 'offline'],
      default: 'healthy',
    },
    monitoringInterruptions: { type: Number, default: 0 },
    confidence: { type: Number, default: 0.75, min: 0, max: 1 },
    riskScore: { type: Number, default: 0, min: 0, max: 100 },
    riskLevel: {
      type: String,
      enum: ['low', 'moderate', 'elevated', 'high', 'critical'],
      default: 'low',
      index: true,
    },
    signalWeights: { type: Schema.Types.Mixed, default: {} },
    riskReasons: { type: [String], default: [] },
    explanation: { type: String, default: '' },
    evidence: {
      type: [
        {
          kind: String,
          check: String,
          detail: String,
          at: Date,
          source: String,
          seq: Number,
          meta: Schema.Types.Mixed,
        },
      ],
      default: [],
    },
    review: {
      status: {
        type: String,
        enum: ['new', 'under_review', 'escalated', 'resolved', 'false_positive'],
        default: 'new',
        index: true,
      },
      decision: { type: String, default: '' },
      reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      reviewedAt: { type: Date, default: null },
      history: {
        type: [
          {
            status: String,
            note: String,
            by: Schema.Types.ObjectId,
            byEmail: String,
            at: Date,
          },
        ],
        default: [],
      },
    },
    detectedAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

remoteAccessDetectionSchema.index({ sessionId: 1, appId: 1 }, { unique: true });
remoteAccessDetectionSchema.index({ companyId: 1, riskScore: -1, lastSeenAt: -1 });
remoteAccessDetectionSchema.index({ examId: 1, riskLevel: 1, confirmedSession: 1 });
remoteAccessDetectionSchema.index({ 'review.status': 1, lastSeenAt: -1 });

module.exports = mongoose.model('RemoteAccessDetection', remoteAccessDetectionSchema);
