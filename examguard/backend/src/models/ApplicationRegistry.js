const mongoose = require('mongoose');
const { Schema } = mongoose;

const applicationRegistrySchema = new Schema(
  {
    appId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ['remote_desktop', 'remote_gaming', 'vnc', 'windows_remote', 'browser_remote', 'enterprise_support', 'screen_share'],
      required: true,
    },
    executables: { type: [String], default: [] },
    publishers: { type: [String], default: [] },
    services: { type: [String], default: [] },
    ports: { type: [Number], default: [] },
    detectionMethods: { type: [String], default: [] },
    confidence: { type: Number, default: 0.9, min: 0, max: 1 },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'high' },
    registryVersion: { type: String, default: '2026.12.14' },
    enabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ApplicationRegistry', applicationRegistrySchema);
