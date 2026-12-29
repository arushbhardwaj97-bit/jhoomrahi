/**
 * Idempotency Key Middleware for state-changing endpoints
 * (connection requests, trip/community joins, posts, listing creation).
 *
 * Storage hierarchy (graceful degradation, zero crashes):
 *  1. Redis (`SET NX EX`) when `REDIS_URL` is active and ready
 *  2. PostgreSQL via Prisma (`prisma.idempotencyKey`) when table/model is available
 *  3. Bounded in-memory TTL Map fallback (single-instance / tests)
 *
 * Semantics:
 *  - Clients send `Idempotency-Key: <unique-key>` (or `X-Idempotency-Key`).
 *  - Request payloads are fingerprinted (canonical SHA-256). Reusing the same key
 *    with a DIFFERENT payload returns `409 Conflict`.
 *  - Completed duplicate requests replay the exact status & JSON body with
 *    `X-Idempotency-Replay: true`.
 *  - Concurrent in-flight duplicate requests (same key + same payload):
 *      - `IDEMPOTENCY_IN_FLIGHT_STRATEGY=wait` (default): polls until the first
 *        request finishes (up to `IDEMPOTENCY_WAIT_TIMEOUT_MS`), then replays its
 *        stored response with `X-Idempotency-Replay: true`. If the first request
 *        fails with 5xx and clears the key, the waiter proceeds to retry cleanly.
 *      - `IDEMPOTENCY_IN_FLIGHT_STRATEGY=reject`: immediately returns `409 Conflict`.
 */

const crypto = require('crypto');
const AppError = require('../utils/AppError');
const { cacheGet, cacheSet, cacheDel, getActiveClient, isClientReady } = require('../utils/cache');
const prisma = require('../config/db');

const DEFAULT_TTL_SECONDS = Number(process.env.IDEMPOTENCY_TTL_SECONDS) || 24 * 60 * 60;
const IN_FLIGHT_TTL_SECONDS = 30;
const MAX_MEMORY_ENTRIES = 5000;
const SAFE_KEY_REGEX = /^[A-Za-z0-9._:/-]{1,128}$/;

// Bounded in-memory fallback store
const memoryStore = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getDefaultStrategy = () => {
  const raw = String(process.env.IDEMPOTENCY_IN_FLIGHT_STRATEGY || 'wait').trim().toLowerCase();
  return raw === 'reject' ? 'reject' : 'wait';
};

const getDefaultWaitTimeoutMs = () => {
  const val = Number(process.env.IDEMPOTENCY_WAIT_TIMEOUT_MS);
  return Number.isFinite(val) && val > 0 ? val : 5000;
};

const getDefaultPollMs = () => {
  const val = Number(process.env.IDEMPOTENCY_WAIT_POLL_MS);
  return Number.isFinite(val) && val >= 5 ? val : 20;
};

const isPrismaIdempotencyAvailable = () =>
  Boolean(
    process.env.NODE_ENV !== 'test' &&
      prisma.idempotencyKey &&
      typeof prisma.idempotencyKey.findUnique === 'function'
  );

const pruneMemoryStore = () => {
  const now = Date.now();
  for (const [k, entry] of memoryStore.entries()) {
    if (entry.expiresAt <= now) {
      memoryStore.delete(k);
    }
  }
  while (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryStore.keys().next().value;
    if (!oldestKey) break;
    memoryStore.delete(oldestKey);
  }
};

/**
 * Deterministic canonical JSON serializer (sorted object keys) for payload hashing.
 */
const canonicalize = (value) => {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
};

const computeRequestHash = (req) => {
  const canonicalBody = canonicalize(req.body ?? null);
  return crypto.createHash('sha256').update(canonicalBody).digest('hex');
};

const readMemoryEntry = (storageKey) => {
  pruneMemoryStore();
  const mem = memoryStore.get(storageKey);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value;
  }
  if (mem) memoryStore.delete(storageKey);
  return null;
};

const writeMemoryEntry = (storageKey, value, ttlSeconds) => {
  pruneMemoryStore();
  memoryStore.set(storageKey, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
};

const readEntry = async (storageKey) => {
  // 1. Redis (distributed source of truth when ready)
  if (isClientReady(getActiveClient())) {
    const fromRedis = await cacheGet(storageKey);
    if (fromRedis) return fromRedis;
  }

  // 2. Fast in-memory cache / fallback
  const fromMemory = readMemoryEntry(storageKey);
  if (fromMemory) return fromMemory;

  // 3. Prisma DB (if migration has been applied and not in unit-test mode)
  if (isPrismaIdempotencyAvailable()) {
    try {
      const row = await prisma.idempotencyKey.findUnique({ where: { key: storageKey } });
      if (row && row.expiresAt > new Date()) {
        const entry = {
          status: row.inFlight ? 'in_flight' : 'completed',
          requestHash: row.responseBody?.__jrRequestHash || null,
          statusCode: row.statusCode,
          body: row.responseBody?.__jrPayload !== undefined ? row.responseBody.__jrPayload : row.responseBody,
          createdAt: row.createdAt.toISOString(),
        };
        writeMemoryEntry(storageKey, entry, DEFAULT_TTL_SECONDS);
        return entry;
      }
    } catch {
      // Table may not exist yet on unmigrated env; fall through cleanly
    }
  }

  return null;
};

const persistEntryExternal = async (storageKey, value, ttlSeconds, meta = {}) => {
  const tasks = [cacheSet(storageKey, value, ttlSeconds)];

  if (isPrismaIdempotencyAvailable()) {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const wrappedBody =
      value.body !== undefined || value.requestHash
        ? { __jrRequestHash: value.requestHash || null, __jrPayload: value.body }
        : undefined;
    tasks.push(
      prisma.idempotencyKey
        .upsert({
          where: { key: storageKey },
          update: {
            inFlight: value.status === 'in_flight',
            statusCode: value.statusCode || null,
            responseBody: wrappedBody,
            expiresAt,
          },
          create: {
            key: storageKey,
            userId: meta.userId || null,
            method: meta.method || 'POST',
            path: meta.path || '/',
            inFlight: value.status === 'in_flight',
            statusCode: value.statusCode || null,
            responseBody: wrappedBody,
            expiresAt,
          },
        })
        .catch(() => {})
    );
  }

  await Promise.allSettled(tasks);
};

const writeEntry = async (storageKey, value, ttlSeconds, meta = {}) => {
  // Update in-memory state synchronously FIRST to eliminate race windows
  writeMemoryEntry(storageKey, value, ttlSeconds);
  await persistEntryExternal(storageKey, value, ttlSeconds, meta);
};

const deleteEntry = async (storageKey) => {
  // Delete in-memory state synchronously FIRST so immediate retries never see stale in_flight
  memoryStore.delete(storageKey);

  const tasks = [cacheDel(storageKey)];
  if (isPrismaIdempotencyAvailable()) {
    tasks.push(
      prisma.idempotencyKey.delete({ where: { key: storageKey } }).catch(() => {})
    );
  }
  await Promise.allSettled(tasks);
};

const buildScopedKey = (req, rawKey) => {
  const actor = req.user?.id || req.ip || 'anon';
  const method = String(req.method || 'POST').toUpperCase();
  const routePath = String(req.originalUrl || req.path || '/').split('?')[0];
  const digest = crypto
    .createHash('sha256')
    .update(`${actor}:${method}:${routePath}:${rawKey}`)
    .digest('hex')
    .slice(0, 40);
  return `jr:idem:${digest}`;
};

const hasPayloadMismatch = (existing, requestHash) =>
  Boolean(existing && existing.requestHash && requestHash && existing.requestHash !== requestHash);

const sendReplay = (res, entry) => {
  res.setHeader('X-Idempotency-Replay', 'true');
  return res.status(entry.statusCode || 200).json(entry.body);
};

/**
 * Waits for an in-flight request with the same key & payload to settle.
 * Returns:
 *  - `{ outcome: 'replay', entry }` when completed
 *  - `{ outcome: 'cleared' }` when the first request failed and cleared the key
 *  - `{ outcome: 'timeout' }` when still in-flight past `waitTimeoutMs`
 */
const waitForInFlightCompletion = async (storageKey, requestHash, waitTimeoutMs, pollMs) => {
  const deadline = Date.now() + waitTimeoutMs;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const current = await readEntry(storageKey);
    if (!current) {
      return { outcome: 'cleared' };
    }
    if (hasPayloadMismatch(current, requestHash)) {
      return { outcome: 'mismatch' };
    }
    if (current.status === 'completed') {
      return { outcome: 'replay', entry: current };
    }
  }
  return { outcome: 'timeout' };
};

/**
 * Express middleware factory.
 * @param {{ ttlSeconds?: number, required?: boolean, inFlightStrategy?: 'wait'|'reject', waitTimeoutMs?: number, pollMs?: number }} [options]
 */
const idempotency = (options = {}) => {
  const ttlSeconds = options.ttlSeconds || DEFAULT_TTL_SECONDS;
  const required = Boolean(options.required);
  const inFlightStrategy = options.inFlightStrategy || getDefaultStrategy();
  const waitTimeoutMs = options.waitTimeoutMs !== undefined ? options.waitTimeoutMs : getDefaultWaitTimeoutMs();
  const pollMs = options.pollMs !== undefined ? options.pollMs : getDefaultPollMs();

  return async (req, res, next) => {
    const rawHeader = req.get('Idempotency-Key') || req.get('X-Idempotency-Key');
    if (!rawHeader) {
      if (required) {
        return next(new AppError('Idempotency-Key header is required for this request.', 400));
      }
      return next();
    }

    const rawKey = String(rawHeader).trim();
    if (!SAFE_KEY_REGEX.test(rawKey)) {
      return next(
        new AppError('Invalid Idempotency-Key header (allowed: 1-128 chars, A-Z, a-z, 0-9, ._:/-).', 400)
      );
    }

    const storageKey = buildScopedKey(req, rawKey);
    const requestHash = computeRequestHash(req);
    const meta = {
      userId: req.user?.id || null,
      method: req.method,
      path: String(req.originalUrl || req.path || '/').split('?')[0],
    };

    const existing = await readEntry(storageKey);
    if (existing) {
      if (hasPayloadMismatch(existing, requestHash)) {
        return next(
          new AppError('Idempotency-Key was already used with a different request payload.', 409)
        );
      }

      if (existing.status === 'completed') {
        return sendReplay(res, existing);
      }

      if (existing.status === 'in_flight') {
        if (inFlightStrategy === 'reject') {
          return next(
            new AppError('A request with this Idempotency-Key is currently being processed. Please retry shortly.', 409)
          );
        }

        // Wait strategy: poll until first request settles, then replay or retry cleanly
        const waited = await waitForInFlightCompletion(storageKey, requestHash, waitTimeoutMs, pollMs);
        if (waited.outcome === 'replay') {
          return sendReplay(res, waited.entry);
        }
        if (waited.outcome === 'mismatch') {
          return next(
            new AppError('Idempotency-Key was already used with a different request payload.', 409)
          );
        }
        if (waited.outcome === 'timeout') {
          return next(
            new AppError('A request with this Idempotency-Key is currently being processed. Please retry shortly.', 409)
          );
        }
        // outcome === 'cleared': fall through to reserve key and execute cleanly
      }
    }

    // Reserve key synchronously in-memory + persist externally
    await writeEntry(
      storageKey,
      { status: 'in_flight', requestHash, createdAt: new Date().toISOString() },
      IN_FLIGHT_TTL_SECONDS,
      meta
    );

    const originalJson = res.json.bind(res);
    let captured = false;

    res.json = (body) => {
      if (!captured) {
        captured = true;
        const statusCode = res.statusCode || 200;
        if (statusCode >= 200 && statusCode < 300) {
          const completedEntry = {
            status: 'completed',
            requestHash,
            statusCode,
            body,
            createdAt: new Date().toISOString(),
          };
          // Synchronous memory update BEFORE sending response prevents race on immediate retry
          writeMemoryEntry(storageKey, completedEntry, ttlSeconds);
          void persistEntryExternal(storageKey, completedEntry, ttlSeconds, meta);
        } else {
          // Synchronous memory delete BEFORE sending error response so immediate retry succeeds
          memoryStore.delete(storageKey);
          void deleteEntry(storageKey);
        }
      }
      return originalJson(body);
    };

    res.on('close', () => {
      if (!captured && !res.writableEnded) {
        memoryStore.delete(storageKey);
        void deleteEntry(storageKey);
      }
    });

    return next();
  };
};

const clearIdempotencyStoreForTesting = () => {
  memoryStore.clear();
};

module.exports = {
  idempotency,
  computeRequestHash,
  canonicalize,
  clearIdempotencyStoreForTesting,
};
