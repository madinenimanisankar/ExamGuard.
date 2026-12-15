const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Exam = require('../models/Exam');
const ExamSession = require('../models/ExamSession');
const env = require('../config/env');
const cache = require('../utils/cache');
const { HttpError } = require('../utils/helpers');

const ACCESS_TTL_MS = 12 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function cookieOptions(maxAge) {
  // Split-domain deployments (e.g. Vercel frontend + Render API) are cross-site,
  // so production uses SameSite=None + Secure; local dev keeps lax.
  const crossSite = env.nodeEnv === 'production';
  const opts = {
    httpOnly: true,
    sameSite: crossSite ? 'none' : 'lax',
    secure: crossSite,
    path: '/',
  };
  if (maxAge != null) opts.maxAge = maxAge;
  return opts;
}

function signAccessToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), role: user.role, tv: user.tokenVersion ?? 0, type: 'access' },
    env.jwtSecret,
    { expiresIn: '12h' }
  );
}

function signRefreshToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), tv: user.tokenVersion ?? 0, type: 'refresh' },
    env.jwtSecret,
    { expiresIn: '7d' }
  );
}

function signAgentToken(user, session) {
  const endsMs = session?.endsAt ? new Date(session.endsAt).getTime() : Date.now() + 3600000;
  const remainingSec = Math.max(900, Math.ceil((endsMs - Date.now()) / 1000) + 900);
  return jwt.sign(
    {
      sub: String(user._id || user),
      sid: String(session._id),
      eid: String(session.examId),
      tv: user.tokenVersion ?? 0,
      type: 'agent',
    },
    env.jwtSecret,
    { expiresIn: remainingSec }
  );
}

function setAuthCookies(res, user) {
  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  res.cookie('access_token', accessToken, cookieOptions(ACCESS_TTL_MS));
  res.cookie('refresh_token', refreshToken, cookieOptions(REFRESH_TTL_MS));
  return { accessToken, refreshToken };
}

function clearAuthCookies(res) {
  const opts = cookieOptions();
  res.clearCookie('access_token', opts);
  res.clearCookie('refresh_token', opts);
}

async function requireAuth(req, res, next) {
  try {
    let token = req.cookies?.access_token;
    if (!token && req.headers.authorization?.startsWith('Bearer ')) token = req.headers.authorization.slice(7);
    if (!token) throw new HttpError(401, 'Not authenticated');
    let payload;
    const tJwt0 = process.hrtime.bigint();
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch {
      throw new HttpError(401, 'Session expired. Please log in again.');
    }
    req.perf?.mark('jwt', Number(process.hrtime.bigint() - tJwt0) / 1e6);
    if (payload.type !== 'access') throw new HttpError(401, 'Invalid token type');
    const cacheKey = `user:${payload.sub}`;
    let user = cache.get(cacheKey);
    if (!user) {
      const fetchUser = () =>
        User.findById(payload.sub)
          .select('_id name email role status companyId emailVerified tokenVersion')
          .lean();
      user = req.perf ? await req.perf.measure('db_user', fetchUser) : await fetchUser();
      if (!user) throw new HttpError(401, 'Account no longer exists');
      cache.set(cacheKey, user, 30000);
    }
    if (user.status === 'suspended' || user.status === 'disabled') {
      cache.del(cacheKey);
      throw new HttpError(403, `Your account is ${user.status}. Contact your platform administrator.`);
    }
    const tokenTv = payload.tv ?? 0;
    const userTv = user.tokenVersion ?? 0;
    if (tokenTv !== userTv) {
      cache.del(cacheKey);
      throw new HttpError(401, 'Session has been revoked. Please log in again.');
    }
    req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403, 'You are not allowed to perform this action'));
    next();
  };
}

function requireHr(req, res, next) {
  if (!req.user || req.user.role !== 'hr' || !req.user.companyId) {
    return next(new HttpError(403, 'Company (HR) account required'));
  }
  req.companyId = req.user.companyId;
  next();
}

async function scopedExam(req, res, next) {
  try {
    const id = req.params.examId || req.params.id;
    const exam = await Exam.findById(id);
    if (!exam || String(exam.companyId) !== String(req.user.companyId)) {
      return next(new HttpError(404, 'Examination not found'));
    }
    req.exam = exam;
    next();
  } catch (e) {
    next(e);
  }
}

async function requireAgentAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) throw new HttpError(401, 'Agent pairing token required');
    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch {
      throw new HttpError(401, 'Agent pairing token expired or invalid');
    }
    if (payload.type !== 'agent' || !payload.sid) throw new HttpError(401, 'Invalid agent token type');

    const [user, session] = await Promise.all([
      User.findById(payload.sub).select('_id email role status tokenVersion').lean(),
      ExamSession.findById(payload.sid),
    ]);
    if (!user || user.status === 'suspended' || user.status === 'disabled' || (payload.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new HttpError(401, 'Candidate session revoked');
    }
    if (!session || String(session.candidateId) !== String(user._id) || session.status !== 'active') {
      throw new HttpError(409, 'Exam session is not active');
    }
    req.user = user;
    req.agentSession = session;
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = {
  cookieOptions,
  signAccessToken,
  signRefreshToken,
  signAgentToken,
  setAuthCookies,
  clearAuthCookies,
  requireAuth,
  requireAgentAuth,
  requireRole,
  requireHr,
  scopedExam,
};
