/**
 * Phase 3 Scale-to-Millions & UI/UX Verification Test Suite
 * Tests: Job Queue fallback & retries, Circuit Breaker state machine,
 * Idempotency Key deduplication/replay, Redis rate limiter adapter,
 * LB health probes, and Phase 3 frontend completeness checks.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_for_phase3_suite_1234567890';

const {
  STATE,
  CircuitBreaker,
  CircuitBreakerOpenError,
  googlePlacesBreaker,
  getAllCircuitBreakersStatus,
} = require('../src/utils/circuitBreaker');
const {
  registerJobHandler,
  enqueueJob,
  waitForQueueIdle,
  getQueueStatus,
  setQueueRedisClientForTesting,
  resetQueueStatsForTesting,
} = require('../src/utils/jobQueue');
const {
  idempotency,
  clearIdempotencyStoreForTesting,
} = require('../src/middlewares/idempotencyMiddleware');
const { HybridRedisRateLimitStore } = require('../src/middlewares/rateLimiters');
const { setRedisClientForTesting } = require('../src/utils/cache');
const { fetchPlacesFromGoogle } = require('../src/utils/placesProvider');
const app = require('../src/app');

const listenTemp = (expressApp) =>
  new Promise((resolve) => {
    const server = http.createServer(expressApp);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });

const closeTemp = (server) => new Promise((resolve) => server.close(resolve));

// ---------------------------------------------------------------------------
// 1. Job Queue Fallback, Retries & Dead Letter
// ---------------------------------------------------------------------------
test('job queue runs non-blockingly in-process fallback with retries and dead-lettering', async () => {
  resetQueueStatsForTesting();
  const seen = [];
  let flakyAttempts = 0;

  registerJobHandler('test.echo', async (payload) => {
    seen.push(payload.value);
  });

  registerJobHandler('test.flaky', async () => {
    flakyAttempts += 1;
    if (flakyAttempts < 2) throw new Error('transient boom');
    seen.push('recovered');
  });

  registerJobHandler('test.alwaysFail', async () => {
    throw new Error('permanent error');
  });

  // Enqueue must return immediately before worker finishes
  const r1 = await enqueueJob('test.echo', { value: 'hello' });
  assert.equal(r1.queued, true);
  assert.equal(r1.mode, 'in_process');
  assert.equal(seen.length, 0, 'job must execute asynchronously without blocking caller');

  await enqueueJob('test.flaky', {}, { maxRetries: 2, backoffMs: 15 });
  await enqueueJob('test.alwaysFail', {}, { maxRetries: 1, backoffMs: 15 });

  const idle = await waitForQueueIdle(2000);
  assert.equal(idle, true);
  assert.ok(seen.includes('hello'));
  assert.ok(seen.includes('recovered'));
  assert.equal(flakyAttempts, 2);

  const status = getQueueStatus();
  assert.equal(status.stats.enqueued, 3);
  assert.equal(status.stats.processed, 2);
  assert.equal(status.stats.failed, 1);
  assert.equal(status.stats.deadLettered, 1);
  assert.ok(status.registeredHandlers.includes('image.optimize'));
  assert.ok(status.registeredHandlers.includes('notification.create'));
  assert.ok(status.registeredHandlers.includes('moderation.scan'));
  assert.ok(status.registeredHandlers.includes('otp.send'));
});

test('job queue supports Redis list push bridge when Redis client is active', async () => {
  resetQueueStatsForTesting();
  const pushed = [];
  setQueueRedisClientForTesting({
    rpush: async (key, val) => {
      pushed.push({ key, val });
      return pushed.length;
    },
  });

  try {
    const res = await enqueueJob('test.echo', { value: 'via-redis' }, { redisOnly: true });
    assert.equal(res.queued, true);
    assert.equal(res.mode, 'redis_list');
    assert.equal(pushed.length, 1);
    const decoded = JSON.parse(pushed[0].val);
    assert.equal(decoded.name, 'test.echo');
    assert.equal(decoded.payload.value, 'via-redis');
  } finally {
    setQueueRedisClientForTesting(null);
  }
});

// ---------------------------------------------------------------------------
// 2. Circuit Breaker State Machine (CLOSED -> OPEN -> HALF_OPEN -> CLOSED)
// ---------------------------------------------------------------------------
test('circuit breaker opens after threshold, fails fast, half-opens, and recovers', async () => {
  const breaker = new CircuitBreaker('test_breaker', {
    failureThreshold: 2,
    resetTimeoutMs: 80,
    halfOpenMaxCalls: 1,
  });

  assert.equal(breaker.getState(), STATE.CLOSED);

  // Trigger 2 failures to open circuit
  await assert.rejects(() => breaker.execute(async () => { throw new Error('err1'); }));
  assert.equal(breaker.getState(), STATE.CLOSED);
  await assert.rejects(() => breaker.execute(async () => { throw new Error('err2'); }));
  assert.equal(breaker.getState(), STATE.OPEN);

  // While OPEN, upstream must NOT be called (fail-fast)
  let upstreamCalled = false;
  await assert.rejects(
    () => breaker.execute(async () => { upstreamCalled = true; return 'ok'; }),
    CircuitBreakerOpenError
  );
  assert.equal(upstreamCalled, false);

  // Fallback works while OPEN
  const fb = await breaker.execute(
    async () => { upstreamCalled = true; return 'ok'; },
    { fallback: () => ({ degraded: true }) }
  );
  assert.deepEqual(fb, { degraded: true });
  assert.equal(upstreamCalled, false);

  // Wait for resetTimeoutMs -> HALF_OPEN
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(breaker.getState(), STATE.HALF_OPEN);

  // Failed probe in HALF_OPEN immediately re-opens circuit
  await assert.rejects(() => breaker.execute(async () => { throw new Error('still down'); }));
  assert.equal(breaker.getState(), STATE.OPEN);

  // Wait again -> HALF_OPEN -> successful probe closes circuit
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(breaker.getState(), STATE.HALF_OPEN);
  const ok = await breaker.execute(async () => 'recovered');
  assert.equal(ok, 'recovered');
  assert.equal(breaker.getState(), STATE.CLOSED);
  assert.ok(breaker.getStatus().metrics.shortCircuits >= 2);
});

test('placesProvider degrades to null cleanly when googlePlacesBreaker is OPEN', async () => {
  const prevKey = process.env.GOOGLE_MAPS_API_KEY;
  process.env.GOOGLE_MAPS_API_KEY = 'fake-test-key';
  googlePlacesBreaker.reset();

  try {
    let calls = 0;
    const failingFetch = async () => {
      calls += 1;
      return { ok: false, status: 500, json: async () => ({}) };
    };

    // Exhaust threshold (default 3)
    for (let i = 0; i < 3; i += 1) {
      const result = await fetchPlacesFromGoogle({ textQuery: 'chai' }, failingFetch);
      assert.equal(result, null);
    }

    assert.equal(googlePlacesBreaker.getState(), STATE.OPEN);
    const callsBeforeOpen = calls;

    // Subsequent call must fail fast without hitting fetch
    const fallbackResult = await fetchPlacesFromGoogle({ textQuery: 'chai' }, failingFetch);
    assert.equal(fallbackResult, null);
    assert.equal(calls, callsBeforeOpen);
  } finally {
    googlePlacesBreaker.reset();
    if (prevKey === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = prevKey;
  }
});

// ---------------------------------------------------------------------------
// 3. Idempotency Key Middleware (Memory + Redis Mock + User Scoping)
// ---------------------------------------------------------------------------
test('idempotency middleware dedupes duplicate requests, replays response, and scopes per user', async () => {
  clearIdempotencyStoreForTesting();
  let handlerExecutions = 0;

  const mini = express();
  mini.use(express.json());
  mini.use((req, _res, next) => {
    const uid = req.get('X-Test-User');
    if (uid) req.user = { id: uid };
    next();
  });
  mini.post('/action', idempotency({ ttlSeconds: 60 }), (req, res) => {
    handlerExecutions += 1;
    if (req.body?.fail) {
      return res.status(500).json({ success: false, message: 'boom' });
    }
    return res.status(201).json({ success: true, run: handlerExecutions });
  });

  const { server, baseUrl } = await listenTemp(mini);
  try {
    // 1. First call executes handler
    const r1 = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'key-123' },
      body: JSON.stringify({}),
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.headers.get('x-idempotency-replay'), null);
    assert.deepEqual(await r1.json(), { success: true, run: 1 });

    // 2. Duplicate call replays exact response without re-running handler
    const r2 = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'key-123' },
      body: JSON.stringify({}),
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.headers.get('x-idempotency-replay'), 'true');
    assert.deepEqual(await r2.json(), { success: true, run: 1 });
    assert.equal(handlerExecutions, 1);

    // 3. Different user with same key executes independently
    const r3 = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u2', 'Idempotency-Key': 'key-123' },
      body: JSON.stringify({}),
    });
    assert.equal(r3.status, 201);
    assert.equal(r3.headers.get('x-idempotency-replay'), null);
    assert.deepEqual(await r3.json(), { success: true, run: 2 });

    // 4. Same key with DIFFERENT payload returns 409 Conflict
    const rConflict = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'key-123' },
      body: JSON.stringify({ amount: 999 }),
    });
    assert.equal(rConflict.status, 409);

    // 5. Invalid key format returns 400
    const rBad = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'bad key with spaces!' },
      body: JSON.stringify({}),
    });
    assert.equal(rBad.status, 400);

    // 6. 5xx failure clears key synchronously so immediate retry succeeds (even with updated payload)
    const rFail = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'retry-key' },
      body: JSON.stringify({ fail: true }),
    });
    assert.equal(rFail.status, 500);
    const rRetry = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'u1', 'Idempotency-Key': 'retry-key' },
      body: JSON.stringify({ fail: false }),
    });
    assert.equal(rRetry.status, 201);
    assert.equal(rRetry.headers.get('x-idempotency-replay'), null);
  } finally {
    await closeTemp(server);
  }
});

test('idempotency wait strategy replays concurrent in-flight duplicates; reject strategy returns 409', async () => {
  clearIdempotencyStoreForTesting();
  let waitRuns = 0;
  let rejectRuns = 0;

  const mini = express();
  mini.use(express.json());
  mini.use((req, _res, next) => {
    req.user = { id: 'conc-user' };
    next();
  });

  mini.post(
    '/wait',
    idempotency({ inFlightStrategy: 'wait', waitTimeoutMs: 2000, pollMs: 15 }),
    async (_req, res) => {
      waitRuns += 1;
      await new Promise((r) => setTimeout(r, 80));
      return res.status(201).json({ success: true, run: waitRuns });
    }
  );

  mini.post(
    '/reject',
    idempotency({ inFlightStrategy: 'reject' }),
    async (_req, res) => {
      rejectRuns += 1;
      await new Promise((r) => setTimeout(r, 80));
      return res.status(201).json({ success: true, run: rejectRuns });
    }
  );

  const { server, baseUrl } = await listenTemp(mini);
  try {
    // 1. Concurrent same-key same-payload with wait strategy -> both get 201, second is replay
    const [w1, w2] = await Promise.all([
      fetch(`${baseUrl}/wait`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-wait' },
        body: JSON.stringify({ item: 'trip-1' }),
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 15));
        return fetch(`${baseUrl}/wait`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-wait' },
          body: JSON.stringify({ item: 'trip-1' }),
        });
      })(),
    ]);

    assert.equal(w1.status, 201);
    assert.equal(w2.status, 201);
    assert.equal(w1.headers.get('x-idempotency-replay'), null);
    assert.equal(w2.headers.get('x-idempotency-replay'), 'true');
    assert.deepEqual(await w1.json(), { success: true, run: 1 });
    assert.deepEqual(await w2.json(), { success: true, run: 1 });
    assert.equal(waitRuns, 1);

    // 2. Concurrent same-key same-payload with reject strategy -> second immediately returns 409
    const [j1, j2] = await Promise.all([
      fetch(`${baseUrl}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-reject' },
        body: JSON.stringify({ item: 'trip-2' }),
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 15));
        return fetch(`${baseUrl}/reject`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'conc-reject' },
          body: JSON.stringify({ item: 'trip-2' }),
        });
      })(),
    ]);

    assert.equal(j1.status, 201);
    assert.equal(j2.status, 409);
    assert.equal(rejectRuns, 1);
  } finally {
    await closeTemp(server);
  }
});

// ---------------------------------------------------------------------------
// 4. Hybrid Redis Rate Limit Store
// ---------------------------------------------------------------------------
test('HybridRedisRateLimitStore uses Redis when ready and falls back cleanly on error', async () => {
  const counts = new Map();
  setRedisClientForTesting({
    status: 'ready',
    incr: async (k) => {
      const next = (counts.get(k) || 0) + 1;
      counts.set(k, next);
      return next;
    },
    pexpire: async () => 1,
    pttl: async () => 5000,
    decr: async (k) => Math.max(0, (counts.get(k) || 1) - 1),
    del: async (k) => { counts.delete(k); return 1; },
  });

  const store = new HybridRedisRateLimitStore('test', 10000);
  const first = await store.increment('127.0.0.1');
  const second = await store.increment('127.0.0.1');
  assert.equal(first.totalHits, 1);
  assert.equal(second.totalHits, 2);

  // Switch to throwing Redis -> must fall back gracefully without crashing
  setRedisClientForTesting({
    status: 'ready',
    incr: async () => { throw new Error('redis down'); },
  });
  const fallback = await store.increment('127.0.0.1');
  assert.equal(fallback.totalHits, 1);

  setRedisClientForTesting(null);
});

// ---------------------------------------------------------------------------
// 5. Load Balancer Probes & CORS Idempotency Headers
// ---------------------------------------------------------------------------
test('LB liveness/readiness/metrics endpoints report stateless, queue, and circuit breaker info', async () => {
  const { server, baseUrl } = await listenTemp(app);
  try {
    const liveRes = await fetch(`${baseUrl}/api/v1/health/live`);
    assert.equal(liveRes.status, 200);
    const liveJson = await liveRes.json();
    assert.equal(liveJson.stateless, true);
    assert.ok(liveJson.instanceId);

    const metricsRes = await fetch(`${baseUrl}/api/v1/health/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsJson = await metricsRes.json();
    assert.ok(metricsJson.data.queue);
    assert.ok(metricsJson.data.circuitBreakers);
    assert.ok(getAllCircuitBreakersStatus().google_places);

    // CORS preflight allows Idempotency-Key
    const preflight = await fetch(`${baseUrl}/api/v1/connections`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5500',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Idempotency-Key',
      },
    });
    assert.equal(preflight.status, 204);
    const allowedHeaders = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase();
    assert.ok(allowedHeaders.includes('idempotency-key'));
  } finally {
    await closeTemp(server);
  }
});

// ---------------------------------------------------------------------------
// 6. Frontend Phase 3 Completeness Verification
// ---------------------------------------------------------------------------
test('Phase 3 frontend features are wired (notifications bell, privacy toggles, city catalog, skeletons, CLS)', () => {
  const root = path.resolve(__dirname, '../..');
  const mainJs = fs.readFileSync(path.join(root, 'assets/js/main.js'), 'utf8');
  const apiJs = fs.readFileSync(path.join(root, 'assets/js/api.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(root, 'assets/css/style.css'), 'utf8');
  const profileHtml = fs.readFileSync(path.join(root, 'profile.html'), 'utf8');
  const cityHtml = fs.readFileSync(path.join(root, 'discover/city.html'), 'utf8');
  const discoverJs = fs.readFileSync(path.join(root, 'assets/js/discover.js'), 'utf8');

  // Notifications bell + optimistic mark-read
  assert.ok(mainJs.includes('initNotificationsBell'));
  assert.ok(mainJs.includes('optimisticMarkNotifRead'));
  assert.ok(mainJs.includes('optimisticMarkAllNotifsRead'));

  // Privacy toggles on profile.html wired to PUT /users/me
  assert.ok(profileHtml.includes('isPrivate'));
  assert.ok(profileHtml.includes('showCity'));
  assert.ok(profileHtml.includes('allowConnectionRequests'));
  assert.ok(profileHtml.includes('togglePrivacyField'));

  // Live city catalog on discover/city.html
  assert.ok(cityHtml.includes('live-city-catalog-grid'));
  assert.ok(discoverJs.includes('loadAndRenderCityCatalog'));
  assert.ok(discoverJs.includes('getDiscoverCities'));

  // Modern CSS polish: skeletons, empty states, CLS aspect ratios, page transitions
  assert.ok(styleCss.includes('aspect-card-media'));
  assert.ok(styleCss.includes('jr-skeleton-card'));
  assert.ok(styleCss.includes('jr-empty-state'));
  assert.ok(styleCss.includes('jr-notif-panel'));
  assert.ok(styleCss.includes('jr-switch'));

  // Idempotency helper wired in api.js
  assert.ok(apiJs.includes('Idempotency-Key'));
  assert.ok(apiJs.includes('createIdempotencyKey'));
});
