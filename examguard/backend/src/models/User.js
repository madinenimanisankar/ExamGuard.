const mongoose = require('mongoose');
const { Schema } = mongoose;

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['hr', 'candidate', 'admin'], required: true },
    status: { type: String, enum: ['active', 'suspended', 'disabled'], default: 'active' },
    suspendedAt: { type: Date, default: null },
    statusReason: { type: String, default: '' },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
    tokenVersion: { type: Number, default: 0 },
    emailVerified: { type: Boolean, default: false },
    verificationTokenHash: { type: String, default: null },
    verificationExpires: { type: Date, default: null },
    resetTokenHash: { type: String, default: null },
    resetExpires: { type: Date, default: null },
  },
  { timestamps: true }
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ companyId: 1, createdAt: -1 });
userSchema.index({ role: 1, status: 1, createdAt: -1 });
userSchema.index({ verificationTokenHash: 1 }, { sparse: true });
userSchema.index({ resetTokenHash: 1 }, { sparse: true });

module.exports = mongoose.model('User', userSchema);
