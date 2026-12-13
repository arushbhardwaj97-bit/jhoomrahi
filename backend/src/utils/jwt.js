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

/**
 * Generates a short-lived JWT access token (15m).
 * @param {{ id: string, role: string }} user
 */
const generateAccessToken = (user) => {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      type: 'access',
    },
    getAccessSecret(),
    { expiresIn: ACCESS_TOKEN_EXPIRY }
  );
};

/**
 * Generates a long-lived JWT refresh token (7d).
 * @param {{ id: string, role: string }} user
 */
const generateRefreshToken = (user) => {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      type: 'refresh',
    },
    getRefreshSecret(),
    { expiresIn: REFRESH_TOKEN_EXPIRY }
  );
};

/**
 * Verifies an access token and ensures its token type is 'access'.
 * @param {string} token
 */
const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret());
  if (decoded.type !== 'access') {
    const err = new Error('Invalid token type');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Verifies a refresh token and ensures its token type is 'refresh'.
 * @param {string} token
 */
const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, getRefreshSecret());
  if (decoded.type !== 'refresh') {
    const err = new Error('Invalid token type');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Generates a short-lived JWT token proving email OTP verification for signup (15m).
 * @param {string} email
 */
const generateSignupToken = (email) => {
  return jwt.sign(
    {
      email,
      type: 'signup_otp',
    },
    getAccessSecret(),
    { expiresIn: SIGNUP_TOKEN_EXPIRY }
  );
};

/**
 * Verifies a signup OTP token and ensures its token type is 'signup_otp'.
 * @param {string} token
 */
const verifySignupToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret());
  if (decoded.type !== 'signup_otp' || !decoded.email) {
    const err = new Error('Invalid signup token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Generates a short-lived JWT token proving security-question verification for password reset (10m).
 * @param {{ id: string, email: string }} user
 */
const generatePasswordResetToken = (user) => {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      type: 'password_reset',
    },
    getAccessSecret(),
    { expiresIn: PASSWORD_RESET_TOKEN_EXPIRY }
  );
};

/**
 * Verifies a password reset token and ensures its token type is 'password_reset'.
 * @param {string} token
 */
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
 * Builds shared cookie flags enforcing HttpOnly, Secure in prod, and SameSite=Lax.
 */
const getBaseCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
});

/**
 * Attaches accessToken and refreshToken as HttpOnly cookies on the response.
 */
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

/**
 * Clears auth cookies using matching cookie attributes.
 */
const clearAuthCookies = (res) => {
  const baseOptions = getBaseCookieOptions();
  res.clearCookie('accessToken', baseOptions);
  res.clearCookie('refreshToken', baseOptions);
};

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  generateSignupToken,
  verifySignupToken,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  setAuthCookies,
  clearAuthCookies,
};
