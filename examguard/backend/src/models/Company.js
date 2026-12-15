const mongoose = require('mongoose');
const { Schema } = mongoose;

const companySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    website: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['pending', 'verified', 'rejected', 'suspended'], default: 'pending' },
    ownerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    candidateGroups: {
      type: [{ name: String, emails: [String], createdAt: { type: Date, default: Date.now } }],
      default: [],
    },
    examTemplates: {
      type: [
        {
          name: String,
          durationMinutes: Number,
          questionTypes: [String],
          adaptiveMode: { type: Boolean, default: false },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

companySchema.index({ status: 1, createdAt: -1 });
companySchema.index({ ownerUserId: 1 });

module.exports = mongoose.model('Company', companySchema);
