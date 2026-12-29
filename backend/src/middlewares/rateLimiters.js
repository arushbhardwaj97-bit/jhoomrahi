const rateLimit = require('express-rate-limit');

const buildRateLimiter = ({ windowMs, max, message, skip }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    ...(skip ? { skip } : {}),
    message: {
      success: false,
      status: 'fail',
      message,
    },
  });

const envInt = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

// Global API limiter
const apiLimiter = buildRateLimiter({
  windowMs: envInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('RATE_LIMIT_MAX_REQUESTS', 200),
  message: 'Too many requests from this IP. Please try again later.',
});

// Strict auth limiter (login/register/forgot-password/refresh)
const authLimiter = buildRateLimiter({
  windowMs: envInt('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('AUTH_RATE_LIMIT_MAX_REQUESTS', 20),
  message: 'Too many authentication attempts. Please try again after 15 minutes.',
});

// Search/discover limiter to prevent scraping & DB abuse
const searchLimiter = buildRateLimiter({
  windowMs: envInt('SEARCH_RATE_LIMIT_WINDOW_MS', 60 * 1000),
  max: envInt('SEARCH_RATE_LIMIT_MAX_REQUESTS', 60),
  message: 'Too many search requests. Please slow down and try again shortly.',
});

// Chat send/create limiter
const chatLimiter = buildRateLimiter({
  windowMs: envInt('CHAT_RATE_LIMIT_WINDOW_MS', 60 * 1000),
  max: envInt('CHAT_RATE_LIMIT_MAX_REQUESTS', 40),
  message: 'You are sending messages too quickly. Please wait a moment.',
});

// Connection request / block / report limiter
const connectLimiter = buildRateLimiter({
  windowMs: envInt('CONNECT_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('CONNECT_RATE_LIMIT_MAX_REQUESTS', 30),
  message: 'Too many connection or safety requests. Please try again later.',
});

// Write mutations limiter (create/update/delete listings, trips, posts)
const writeLimiter = buildRateLimiter({
  windowMs: envInt('WRITE_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('WRITE_RATE_LIMIT_MAX_REQUESTS', 60),
  message: 'Too many write requests. Please wait before posting again.',
});

module.exports = {
  buildRateLimiter,
  apiLimiter,
  authLimiter,
  searchLimiter,
  chatLimiter,
  connectLimiter,
  writeLimiter,
};
