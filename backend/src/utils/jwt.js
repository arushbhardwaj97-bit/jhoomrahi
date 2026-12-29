const jwt = require('jsonwebtoken');

const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_EXPIRY = '7d';
const SIGNUP_TOKEN_EXPIRY = '15m';
const PASSWORD_RESET_TOKEN_EXPIRY = '10m';
const ACCESS_TOKEN_MAX_AGE_MS = 15 * 60 * 1000;
const REFRESH_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const getAccessSecret = () => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not defined in environment variables');
  }
  return process.env.JWT_SECRET;
};

const getRefreshSecret = () => {
  return process.env.JWT_REFRESH_SECRET || getAccessSecret();
};

const isProduction = () =>
  process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';

/**
 * Generates a short-lived JWT access token (15m).
 */
const generateAccessToken = (user, sessionId) => {
  const payload = {
    sub: user.id,
    role: user.role,
    type: 'access',
  };
  if (sessionId) payload.sessionId = sessionId;
  return jwt.sign(payload, getAccessSecret(), { expiresIn: ACCESS_TOKEN_EXPIRY });
};

/**
 * Generates a long-lived JWT refresh token (7d).
 */
const generateRefreshToken = (user, sessionId) => {
  const payload = {
    sub: user.id,
    role: user.role,
    type: 'refresh',
  };
  if (sessionId) payload.sessionId = sessionId;
  return jwt.sign(payload, getRefreshSecret(), { expiresIn: REFRESH_TOKEN_EXPIRY });
};

const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret());
  if (decoded.type !== 'access') {
    const err = new Error('Invalid token type');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, getRefreshSecret());
  if (decoded.type !== 'refresh') {
    const err = new Error('Invalid token type');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

const generateSignupToken = (email) => {
  return jwt.sign(
    { email, type: 'signup_otp' },
    getAccessSecret(),
    { expiresIn: SIGNUP_TOKEN_EXPIRY }
  );
};

const verifySignupToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret());
  if (decoded.type !== 'signup_otp' || !decoded.email) {
    const err = new Error('Invalid signup token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

const generatePasswordResetToken = (user) => {
  return jwt.sign(
    { sub: user.id, email: user.email, type: 'password_reset' },
    getAccessSecret(),
    { expiresIn: PASSWORD_RESET_TOKEN_EXPIRY }
  );
};

const verifyPasswordResetToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret());
  if (decoded.type !== 'password_reset' || !decoded.sub || !decoded.email) {
    const err = new Error('Invalid password reset token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Cookie flags:
 * - Production (Vercel frontend -> Render backend): SameSite=None + Secure=true
 * - Local HTTP dev: SameSite=Lax + Secure=false
 */
const getBaseCookieOptions = () => {
  const prod = isProduction();
  return {
    httpOnly: true,
    secure: prod,
    sameSite: prod ? 'none' : 'lax',
    path: '/',
  };
};

const setAuthCookies = (res, accessToken, refreshToken) => {
  const baseOptions = getBaseCookieOptions();

  res.cookie('accessToken', accessToken, {
    ...baseOptions,
    maxAge: ACCESS_TOKEN_MAX_AGE_MS,
  });

  res.cookie('refreshToken', refreshToken, {
    ...baseOptions,
    maxAge: REFRESH_TOKEN_MAX_AGE_MS,
  });
};

const extractSessionIdFromCookies = (cookies) => {
  const candidates = [
    { token: cookies?.refreshToken, secret: getRefreshSecret(), expectedType: 'refresh' },
    { token: cookies?.accessToken, secret: getAccessSecret(), expectedType: 'access' },
  ];

  for (const { token, secret, expectedType } of candidates) {
    if (!token) continue;
    try {
      const decoded = jwt.verify(token, secret, { ignoreExpiration: true });
      if (decoded?.type === expectedType && decoded?.sessionId) {
        return decoded.sessionId;
      }
    } catch {
      // ignore malformed tokens
    }
  }
  return null;
};

const clearAuthCookies = (res) => {
  const baseOptions = getBaseCookieOptions();
  res.clearCookie('accessToken', baseOptions);
  res.clearCookie('refreshToken', baseOptions);
};

module.exports = {
  isProduction,
  getBaseCookieOptions,
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  generateSignupToken,
  verifySignupToken,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  extractSessionIdFromCookies,
  setAuthCookies,
  clearAuthCookies,
};