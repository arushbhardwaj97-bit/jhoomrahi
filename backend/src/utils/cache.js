/**
 * Redis cache layer with graceful fallback.
 * Uses `REDIS_URL` via `ioredis`. If Redis is not configured or temporarily unavailable,
 * operations cleanly fall back to bypassing the cache (never crashing requests/tests).
 */

const { logger } = require('./logger');

const DEFAULT_TTL_SECONDS = Number(process.env.CACHE_DEFAULT_TTL_SECONDS) || 120;

let redisClient = null;
let initialized = false;
let customClientOverride = null;

// In-process telemetry
const stats = {
  hits: 0,
  misses: 0,
  sets: 0,
  invalidations: 0,
  errors: 0,
};

const getActiveClient = () => customClientOverride || redisClient;

const initRedis = () => {
  if (initialized) return redisClient;
  initialized = true;

  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (!redisUrl) {
    logger.debug('REDIS_URL not configured; cache running in graceful pass-through mode.');
    return null;
  }

  try {
    const Redis = require('ioredis');
    redisClient = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      enableOfflineQueue: false,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 250, 1500)),
    });

    redisClient.on('error', (err) => {
      stats.errors += 1;
      logger.warn({ err: err.message }, 'Redis error; falling back to database.');
    });

    redisClient.on('ready', () => {
      logger.info('Connected to Redis cache.');
    });

    redisClient.connect().catch((err) => {
      logger.warn({ err: err.message }, 'Initial Redis connection failed; continuing without cache.');
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'ioredis unavailable; continuing without cache.');
    redisClient = null;
  }

  return redisClient;
};

/**
 * Injects a custom/mock Redis client (used by unit/integration tests).
 */
const setRedisClientForTesting = (client) => {
  customClientOverride = client;
};

const closeRedis = async () => {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    }
  }
  redisClient = null;
  initialized = false;
};

const isClientReady = (client) => {
  if (!client) return false;
  if (typeof client.status === 'string') {
    return client.status === 'ready';
  }
  return true; // Support minimal mock clients in tests
};

const cacheGet = async (key) => {
  const client = getActiveClient();
  if (!isClientReady(client)) return null;
  try {
    const raw = await client.get(key);
    if (raw === null || raw === undefined) {
      stats.misses += 1;
      return null;
    }
    stats.hits += 1;
    return JSON.parse(raw);
  } catch {
    stats.errors += 1;
    return null;
  }
};

const cacheSet = async (key, value, ttlSeconds = DEFAULT_TTL_SECONDS) => {
  const client = getActiveClient();
  if (!isClientReady(client)) return false;
  try {
    const serialized = JSON.stringify(value);
    if (ttlSeconds > 0) {
      await client.set(key, serialized, 'EX', ttlSeconds);
    } else {
      await client.set(key, serialized);
    }
    stats.sets += 1;
    return true;
  } catch {
    stats.errors += 1;
    return false;
  }
};

const cacheDel = async (key) => {
  const client = getActiveClient();
  if (!isClientReady(client)) return 0;
  try {
    const count = await client.del(key);
    stats.invalidations += 1;
    return count;
  } catch {
    stats.errors += 1;
    return 0;
  }
};

/**
 * Deletes all cache keys matching a glob pattern (uses SCAN when available, never KEYS in prod).
 */
const cacheInvalidatePattern = async (pattern) => {
  const client = getActiveClient();
  if (!isClientReady(client)) return 0;
  try {
    let deleted = 0;
    if (typeof client.scan === 'function') {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = nextCursor;
        if (Array.isArray(keys) && keys.length > 0) {
          deleted += await client.del(...keys);
        }
      } while (cursor !== '0');
    } else if (typeof client.keys === 'function') {
      const keys = await client.keys(pattern);
      if (Array.isArray(keys) && keys.length > 0) {
        deleted += await client.del(...keys);
      }
    }
    stats.invalidations += deleted;
    return deleted;
  } catch {
    stats.errors += 1;
    return 0;
  }
};

/**
 * Read-through cache helper: returns `{ value, hit }`.
 */
const getOrSetCache = async (key, ttlSeconds, loaderFn) => {
  const cached = await cacheGet(key);
  if (cached !== null) {
    return { value: cached, hit: true };
  }
  const value = await loaderFn();
  if (value !== undefined && value !== null) {
    await cacheSet(key, value, ttlSeconds);
  }
  return { value, hit: false };
};

/**
 * Builds deterministic cache keys from route prefix + sorted query params.
 */
const buildCacheKey = (prefix, params = {}) => {
  const entries = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  const suffix = entries.length
    ? entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')
    : 'default';
  return `jr:${prefix}:${suffix}`;
};

const getCacheStatus = async () => {
  const client = getActiveClient();
  const configured = Boolean(customClientOverride || (process.env.REDIS_URL || '').trim());
  if (!configured) {
    return { configured: false, status: 'disabled', stats: { ...stats } };
  }
  if (!isClientReady(client)) {
    return { configured: true, status: client?.status || 'disconnected', stats: { ...stats } };
  }
  try {
    if (typeof client.ping === 'function') {
      const pong = await client.ping();
      return { configured: true, status: pong === 'PONG' ? 'ready' : 'degraded', stats: { ...stats } };
    }
    return { configured: true, status: 'ready', stats: { ...stats } };
  } catch {
    return { configured: true, status: 'error', stats: { ...stats } };
  }
};

module.exports = {
  initRedis,
  closeRedis,
  getActiveClient,
  isClientReady,
  setRedisClientForTesting,
  cacheGet,
  cacheSet,
  cacheDel,
  cacheInvalidatePattern,
  getOrSetCache,
  buildCacheKey,
  getCacheStatus,
  DEFAULT_TTL_SECONDS,
};
