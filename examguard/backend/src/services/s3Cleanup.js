// S3/R2 Object Cleanup Service
// Periodically deletes expired media objects from S3/R2 when MEDIA_STORAGE_PROVIDER=s3
// Complements MongoDB TTL index on MediaCapture.expiresAt using zero-dep AWS SigV4 requests.
const MediaCapture = require('../models/MediaCapture');
const mediaStorage = require('./mediaStorage');

async function cleanupExpiredS3Objects() {
  if (!mediaStorage.isS3Enabled()) {
    return { deleted: 0, skipped: true, reason: 'S3 not enabled' };
  }

  const now = new Date();
  const expiredCaptures = await MediaCapture.find({
    storageProvider: 's3',
    expiresAt: { $ne: null, $lt: now },
    $or: [{ objectKey: { $ne: '' } }, { objectUrl: { $ne: '' } }],
  })
    .select('_id objectKey objectUrl')
    .limit(500)
    .lean();

  if (!expiredCaptures.length) {
    return { deleted: 0, skipped: false, reason: 'No expired objects' };
  }

  const keys = expiredCaptures.map((c) => c.objectKey || mediaStorage.extractS3Key(c.objectUrl)).filter(Boolean);
  const { deleted } = await mediaStorage.deleteS3Objects(keys);
  return { deleted, skipped: false };
}

function startCleanupScheduler(intervalMs = 6 * 60 * 60 * 1000) {
  if (!mediaStorage.isS3Enabled()) return { stop: () => {} };

  const run = async () => {
    try {
      await cleanupExpiredS3Objects();
    } catch (err) {
      console.error('[s3Cleanup] Cleanup error:', err.message);
    }
  };

  run();
  const interval = setInterval(run, intervalMs);
  interval.unref?.();
  return { stop: () => clearInterval(interval) };
}

module.exports = { cleanupExpiredS3Objects, startCleanupScheduler };
