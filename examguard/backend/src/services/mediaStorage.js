// Zero-dependency AWS SigV4 S3/Cloudflare R2 presigner & object cleanup helper.
// Falls back cleanly to MongoDB Base64 capture mode when S3 env variables are unset.
const crypto = require('crypto');

function hmac(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

function sha256Hex(msg) {
  return crypto.createHash('sha256').update(msg).digest('hex');
}

function isS3Enabled() {
  return (
    (process.env.MEDIA_STORAGE_PROVIDER || '').toLowerCase() === 's3' &&
    Boolean(process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY)
  );
}

function signS3Url({ method, key, expiresSec = 300 }) {
  if (!isS3Enabled()) return null;

  const bucket = process.env.S3_BUCKET;
  const region = process.env.S3_REGION || 'auto';
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  const endpointRaw = (process.env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`).replace(/\/+$/, '');
  const parsed = new URL(endpointRaw);

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const cleanKey = String(key).replace(/^\/+/, '');
  const basePath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${bucket}/${cleanKey}`.split('/').map(encodeURIComponent).join('/').replace(/%2F/g, '/');

  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSec),
    'X-Amz-SignedHeaders': 'host',
  });
  params.sort();
  const canonicalQuery = params.toString();
  const canonicalHeaders = `host:${parsed.host}\n`;
  const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;

  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const signedUrl = `${parsed.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  const publicBase = (process.env.S3_PUBLIC_BASE_URL || `${parsed.origin}${basePath}/${bucket}`).replace(/\/+$/, '');
  const objectUrl = `${publicBase}/${cleanKey}`;

  return { signedUrl, objectUrl, key: cleanKey };
}

function extractS3Key(keyOrUrl) {
  const raw = String(keyOrUrl || '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) return raw.replace(/^\/+/, '');
  try {
    const u = new URL(raw);
    const bucket = String(process.env.S3_BUCKET || '').trim();
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    if (bucket && parts[0] === bucket) return parts.slice(1).join('/');
    return parts.join('/');
  } catch {
    return '';
  }
}

function createPresignedPutUrl({ key, contentType = 'application/octet-stream', expiresSec = 300 }) {
  const out = signS3Url({ method: 'PUT', key, expiresSec });
  if (!out) return null;
  return { uploadUrl: out.signedUrl, objectUrl: out.objectUrl, key: out.key, contentType };
}

function createPresignedGetUrl({ keyOrUrl, expiresSec = 900 }) {
  const key = extractS3Key(keyOrUrl);
  if (!key) return null;
  const out = signS3Url({ method: 'GET', key, expiresSec });
  return out ? out.signedUrl : null;
}

async function deleteS3Objects(keys) {
  if (!isS3Enabled() || !Array.isArray(keys) || keys.length === 0) return { deleted: 0 };
  let deleted = 0;
  for (const k of keys) {
    const cleanKey = extractS3Key(k);
    if (!cleanKey) continue;
    const signed = signS3Url({ method: 'DELETE', key: cleanKey, expiresSec: 120 });
    if (!signed) continue;
    try {
      const resp = await fetch(signed.signedUrl, { method: 'DELETE' });
      if (resp.ok || resp.status === 204 || resp.status === 404) deleted += 1;
    } catch { /* ignore individual transient delete failures */ }
  }
  return { deleted };
}

module.exports = { isS3Enabled, extractS3Key, createPresignedPutUrl, createPresignedGetUrl, deleteS3Objects };
