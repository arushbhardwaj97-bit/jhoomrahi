const crypto = require('crypto');
const AppError = require('../utils/AppError');
const { isProduction } = require('../utils/jwt');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_COOKIE_NAME = 'csrfToken';
const CSRF_HEADER_NAME = 'x-csrf-token';
const CUSTOM_CSRF_HEADER = 'x-requested-with';
const ALLOWED_CUSTOM_HEADER_VALUES = new Set(['jhoomrahi', 'xmlhttprequest', 'fetch']);

const getAllowedOrigins = () => {
  const rawEnv = [process.env.CORS_ORIGIN, process.env.CORS_ALLOWED_ORIGINS]
    .filter(Boolean)
    .join(',');
  const envOrigins = rawEnv
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return new Set([
    'https://jhoomrahi.vercel.app',
    'http://localhost:5500',
    'http://127.0.0.1:5500',
    'http://localhost:8000',
    'http://127.0.0.1:8000',
    ...envOrigins,
  ]);
};

const extractOriginFromReferer = (referer) => {
  if (!referer || typeof referer !== 'string') return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
};

const generateCsrfToken = () => crypto.randomBytes(32).toString('hex');

const getCsrfCookieOptions = () => {
  const prod = isProduction();
  return {
    httpOnly: false, // readable for same-origin double-submit
    secure: prod,
    sameSite: prod ? 'none' : 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
};

const issueCsrfCookie = (res, existingToken) => {
  const token = existingToken && /^[a-f0-9]{64}$/i.test(existingToken)
    ? existingToken
    : generateCsrfToken();
  res.cookie(CSRF_COOKIE_NAME, token, getCsrfCookieOptions());
  return token;
};

const timingSafeStringEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Cross-site-compatible CSRF protection for Vercel <-> Render architecture:
 * 1. For state-changing methods (POST/PUT/PATCH/DELETE), verifies Origin/Referer
 *    matches the CORS whitelist whenever either header is present (prevents login CSRF
 *    and cross-site form submissions).
 * 2. When auth cookies are present on a browser request (Origin/Referer set), requires
 *    either a matching double-submit X-CSRF-Token header OR a CORS-preflighted custom
 *    X-Requested-With header (strict double-submit enforceable via CSRF_STRICT_DOUBLE_SUBMIT=true).
 */
const csrfProtection = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }

  const allowedOrigins = getAllowedOrigins();
  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');

  if (originHeader) {
    if (!allowedOrigins.has(originHeader)) {
      return next(new AppError('CSRF protection: Origin is not allowed.', 403));
    }
  } else if (refererHeader) {
    const refererOrigin = extractOriginFromReferer(refererHeader);
    if (!refererOrigin || !allowedOrigins.has(refererOrigin)) {
      return next(new AppError('CSRF protection: Referer origin is not allowed.', 403));
    }
  }

  const hasAuthCookie = Boolean(req.cookies?.accessToken || req.cookies?.refreshToken);
  const isBrowserRequest = Boolean(originHeader || refererHeader);

  if (hasAuthCookie && isBrowserRequest) {
    const headerToken = req.get(CSRF_HEADER_NAME);
    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
    const hasValidDoubleSubmit =
      Boolean(headerToken && cookieToken && timingSafeStringEqual(headerToken, cookieToken));

    const strictMode = process.env.CSRF_STRICT_DOUBLE_SUBMIT === 'true';
    if (strictMode) {
      if (!hasValidDoubleSubmit) {
        return next(new AppError('CSRF protection: Invalid or missing CSRF token.', 403));
      }
      return next();
    }

    const customHeader = String(req.get(CUSTOM_CSRF_HEADER) || '').trim().toLowerCase();
    const hasValidCustomHeader = ALLOWED_CUSTOM_HEADER_VALUES.has(customHeader);

    if (!hasValidDoubleSubmit && !hasValidCustomHeader) {
      return next(
        new AppError(
          'CSRF protection: Missing X-CSRF-Token or X-Requested-With verification header.',
          403
        )
      );
    }
  }

  return next();
};

module.exports = {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  CUSTOM_CSRF_HEADER,
  getAllowedOrigins,
  generateCsrfToken,
  getCsrfCookieOptions,
  issueCsrfCookie,
  csrfProtection,
};
