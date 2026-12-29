const rateLimit = require('express-rate-limit');
const { getActiveClient, isClientReady } = require('../utils/cache');

/**
 * Zero-dependency Redis store adapter for `express-rate-limit` (supports
 * horizontal scaling across multiple API instances when `REDIS_URL` is ready).
 * Falls back transparently to in-memory counting if Redis is offline or unset.
 */
class HybridRedisRateLimitStore {
  constructor(prefix, windowMs) {
    this.prefix = prefix;
    this.windowMs = windowMs;
    this.localHits = new Map();
  }

  init(options) {
    if (options && options.windowMs) {
      this.windowMs = options.windowMs;
    }
  }

  _incrementLocal(key) {
    const now = Date.now();
    let entry = this.localHits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { totalHits: 1, resetAt: now + this.windowMs };
      this.localHits.set(key, entry);
      if (this.localHits.size > 10000) {
        for (const [k, v] of this.localHits.entries()) {
          if (v.resetAt <= now) this.localHits.delete(k);
        }
      }
    } else {
      entry.totalHits += 1;
    }
    return { totalHits: entry.totalHits, resetTime: new Date(entry.resetAt) };
  }

  async increment(key) {
    const redisKey = `jr:rl:${this.prefix}:${key}`;
    const client = getActiveClient();
    if (isClientReady(client) && typeof client.incr === 'function') {
      try {
        const hits = await client.incr(redisKey);
        if (hits === 1 && typeof client.pexpire === 'function') {
          await client.pexpire(redisKey, this.windowMs);
        }
        let ttlMs = this.windowMs;
        if (typeof client.pttl === 'function') {
          const reported = await client.pttl(redisKey);
          if (reported > 0) ttlMs = reported;
        }
        return {
          totalHits: Number(hits),
          resetTime: new Date(Date.now() + ttlMs),
        };
      } catch {
        // Fallback to local counter on transient Redis errors
      }
    }
    return this._incrementLocal(key);
  }

  async decrement(key) {
    const redisKey = `jr:rl:${this.prefix}:${key}`;
    const client = getActiveClient();
    if (isClientReady(client) && typeof client.decr === 'function') {
      try {
        await client.decr(redisKey);
        return;
      } catch {
        // fallback below
      }
    }
    const entry = this.localHits.get(key);
    if (entry && entry.totalHits > 0) entry.totalHits -= 1;
  }

  async resetKey(key) {
    const redisKey = `jr:rl:${this.prefix}:${key}`;
    const client = getActiveClient();
    if (isClientReady(client) && typeof client.del === 'function') {
      try {
        await client.del(redisKey);
      } catch {
        // ignore
      }
    }
    this.localHits.delete(key);
  }
}

const buildRateLimiter = ({ windowMs, max, message, skip, prefix = 'default' }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store: new HybridRedisRateLimitStore(prefix, windowMs),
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
  prefix: 'api',
  windowMs: envInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('RATE_LIMIT_MAX_REQUESTS', 200),
  message: 'Too many requests from this IP. Please try again later.',
});

// Strict auth limiter (login/register/forgot-password/refresh)
const authLimiter = buildRateLimiter({
  prefix: 'auth',
  windowMs: envInt('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('AUTH_RATE_LIMIT_MAX_REQUESTS', 20),
  message: 'Too many authentication attempts. Please try again after 15 minutes.',
});

// Search/discover limiter to prevent scraping & DB abuse
const searchLimiter = buildRateLimiter({
  prefix: 'search',
  windowMs: envInt('SEARCH_RATE_LIMIT_WINDOW_MS', 60 * 1000),
  max: envInt('SEARCH_RATE_LIMIT_MAX_REQUESTS', 60),
  message: 'Too many search requests. Please slow down and try again shortly.',
});

// Chat send/create limiter
const chatLimiter = buildRateLimiter({
  prefix: 'chat',
  windowMs: envInt('CHAT_RATE_LIMIT_WINDOW_MS', 60 * 1000),
  max: envInt('CHAT_RATE_LIMIT_MAX_REQUESTS', 40),
  message: 'You are sending messages too quickly. Please wait a moment.',
});

// Connection request / block / report limiter
const connectLimiter = buildRateLimiter({
  prefix: 'connect',
  windowMs: envInt('CONNECT_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('CONNECT_RATE_LIMIT_MAX_REQUESTS', 30),
  message: 'Too many connection or safety requests. Please try again later.',
});

// Write mutations limiter (create/update/delete listings, trips, posts)
const writeLimiter = buildRateLimiter({
  prefix: 'write',
  windowMs: envInt('WRITE_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('WRITE_RATE_LIMIT_MAX_REQUESTS', 60),
  message: 'Too many write requests. Please wait before posting again.',
});

module.exports = {
  HybridRedisRateLimitStore,
  buildRateLimiter,
  apiLimiter,
  authLimiter,
  searchLimiter,
  chatLimiter,
  connectLimiter,
  writeLimiter,
};
