/**
 * Phase 2 End-to-End Verification Suite:
 * Security (Argon2id + bcrypt migration, CSRF/Origin, XSS, upload magic bytes, rate limits, RBAC),
 * Performance (Redis cache hit/invalidation/fallback, Brotli compression, pagination caps, WebP, indexes),
 * Reliability (P95 metrics, timeouts/retries, structured Request ID, health checks, frontend checks).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcrypt');
const sharp = require('sharp');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase2_test_jwt_secret_key_1234567890_abcdef';
process.env.ARGON2_MEMORY_COST = '4096';
process.env.ARGON2_TIME_COST = '1';
process.env.ARGON2_PARALLELISM = '1';
process.env.RATE_LIMIT_MAX_REQUESTS = '500';
process.env.SEARCH_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.AUTH_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.CONNECT_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.CHAT_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.WRITE_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.CORS_ALLOWED_ORIGINS = 'https://jhoomrahi.vercel.app';
delete process.env.REDIS_URL;

const prisma = require('../src/config/db');
const {
  hashPassword,
  isArgon2Hash,
  isBcryptHash,
  verifyPasswordWithMigration,
} = require('../src/utils/password');
const { sanitizeText, sanitizeDeep } = require('../src/utils/sanitize');
const {
  validateImageBuffer,
  processImageValue,
  detectImageMagicType,
} = require('../src/utils/uploadSecurity');
const {
  setRedisClientForTesting,
  getCacheStatus,
  cacheInvalidatePattern,
} = require('../src/utils/cache');
const { getPaginationParams, MAX_PAGE_LIMIT } = require('../src/utils/pagination');
const { withTimeout, retryWithBackoff, fetchWithRetry } = require('../src/utils/httpClient');
const { buildRateLimiter } = require('../src/middlewares/rateLimiters');
const { resetMetrics } = require('../src/utils/metrics');
const { sanitizePublicRole } = require('../src/utils/userSelect');

// In-memory Prisma mock
const uuid = () => crypto.randomUUID();
const users = [];
const sessions = [];
const pgs = [];
const cities = [];
const notifications = [];
let forceDbFailure = false;

const pick = (obj, select) => {
  if (!obj) return null;
  if (!select) return { ...obj };
  const out = {};
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = obj[k];
  }
  return out;
};

prisma.$queryRaw = async () => {
  if (forceDbFailure) throw new Error('DB connection lost');
  return [{ '?column?': 1 }];
};
prisma.$transaction = async (ops) => (typeof ops === 'function' ? ops(prisma) : Promise.all(ops));
prisma.user = {
  findUnique: async ({ where, select }) => {
    const u = users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
    return pick(u, select);
  },
  create: async ({ data, select }) => {
    const u = {
      id: uuid(),
      isVerified: false,
      trustScore: 50,
      streakCount: 0,
      lastStreakDate: null,
      warningCount: 0,
      isBanned: false,
      banReason: null,
      isPrivate: false,
      showCity: true,
      showSaved: true,
      allowConnectionRequests: true,
      createdAt: new Date(),
      ...data,
    };
    users.push(u);
    return pick(u, select);
  },
  update: async ({ where, data, select }) => {
    const u = users.find((x) => x.id === where.id);
    if (!u) throw new Error('User not found');
    Object.assign(u, data);
    return pick(u, select);
  },
  findMany: async ({ skip = 0, take = 12, select } = {}) =>
    users.slice(skip, skip + take).map((u) => pick(u, select)),
  count: async () => users.length,
};
prisma.session = {
  create: async ({ data }) => {
    const s = { id: uuid(), createdAt: new Date(), lastActiveAt: new Date(), ...data };
    sessions.push(s);
    return s;
  },
  findUnique: async ({ where }) => {
    const s = sessions.find((x) => x.id === where.id);
    if (!s) return null;
    const u = users.find((x) => x.id === s.userId);
    return { ...s, user: u };
  },
  update: async ({ where, data }) => {
    const s = sessions.find((x) => x.id === where.id);
    if (s) Object.assign(s, data);
    return s;
  },
  deleteMany: async () => ({ count: 0 }),
};
prisma.pG = {
  findMany: async ({ skip = 0, take = 12 } = {}) => pgs.slice(skip, skip + take),
  count: async () => pgs.length,
  findUnique: async ({ where }) => pgs.find((p) => p.id === where.id) || null,
  create: async ({ data }) => {
    const p = { id: uuid(), createdAt: new Date(), ...data };
    pgs.push(p);
    return p;
  },
  update: async ({ where, data }) => {
    const p = pgs.find((x) => x.id === where.id);
    if (p) Object.assign(p, data);
    return p;
  },
  delete: async ({ where }) => {
    const idx = pgs.findIndex((x) => x.id === where.id);
    if (idx >= 0) pgs.splice(idx, 1);
  },
};
prisma.city = {
  findMany: async () => cities,
};
prisma.trip = { count: async () => 0, findMany: async () => [] };
prisma.communityPost = { count: async () => 0, findMany: async () => [] };
prisma.report = { count: async () => 0, findMany: async () => [] };
prisma.chatSafetyEvent = { count: async () => 0, findMany: async () => [] };
prisma.notification = {
  findMany: async ({ skip = 0, take = 12 } = {}) => notifications.slice(skip, skip + take),
  count: async () => notifications.length,
};

// Seed 25 large PG records so Brotli compression exceeds 1KB threshold
for (let i = 0; i < 25; i += 1) {
  pgs.push({
    id: `demo-pg-p2-${String(i).padStart(2, '0')}`,
    title: `Emerald Heights Student Co-Living Residency Suite #${i}`,
    city: 'Bengaluru',
    area: 'HSR Layout Sector 2',
    rent: 12000 + i * 250,
    deposit: 25000,
    amenities: ['High-Speed WiFi', 'Daily Housekeeping', 'Power Backup', 'Nutritious Meals'],
    images: ['https://example.com/pg.webp'],
    description: 'Clean, secure, verified co-living accommodation near metro and startup hubs with study lounge.',
    moderationStatus: 'APPROVED',
    ownerId: 'owner-1',
    createdAt: new Date(),
  });
}
cities.push({
  id: 'city-blr',
  slug: 'bengaluru',
  name: 'Bengaluru',
  state: 'Karnataka',
  latitude: 12.9716,
  longitude: 77.5946,
  localities: [],
  colleges: [],
  _count: { localities: 0, colleges: 0 },
});

const app = require('../src/app');

let server;
let baseUrl;
let rootUrl;

const parseSetCookies = (res) => {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const map = {};
  for (const c of list) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) map[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return { raw: list, map, header: Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ') };
};

test.before(async () => {
  resetMetrics();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  rootUrl = `http://127.0.0.1:${addr.port}`;
  baseUrl = `${rootUrl}/api/v1`;
});

test.after(async () => {
  setRedisClientForTesting(null);
  await new Promise((resolve) => server.close(resolve));
});

// Helper: In-memory mock Redis
function createMockRedis() {
  const kv = new Map();
  return {
    status: 'ready',
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async set(k, v) { kv.set(k, v); return 'OK'; },
    async del(...keys) {
      let c = 0;
      for (const k of keys) if (kv.delete(k)) c += 1;
      return c;
    },
    async scan(_cursor, _match, pattern) {
      const rx = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      return ['0', Array.from(kv.keys()).filter((k) => rx.test(k))];
    },
    async ping() { return 'PONG'; },
    _kv: kv,
  };
}

// ---------------------------------------------------------------------------
// 1. Password Hashing: Argon2id + Transparent Bcrypt Migration
// ---------------------------------------------------------------------------
test('Argon2id hashes passwords cleanly and flags legacy bcrypt hashes for migration', async () => {
  const argonHash = await hashPassword('StrongPass@2026!');
  assert.ok(isArgon2Hash(argonHash), 'Expected Argon2id hash prefix');
  assert.equal((await verifyPasswordWithMigration('StrongPass@2026!', argonHash)).valid, true);
  assert.equal((await verifyPasswordWithMigration('WrongPass', argonHash)).valid, false);

  const legacyBcrypt = await bcrypt.hash('LegacyPass@2026!', 4);
  assert.ok(isBcryptHash(legacyBcrypt));
  const check = await verifyPasswordWithMigration('LegacyPass@2026!', legacyBcrypt);
  assert.equal(check.valid, true);
  assert.equal(check.needsRehash, true);
  assert.equal(check.algorithm, 'bcrypt');
});

test('POST /auth/login transparently migrates legacy bcrypt DB password to Argon2id', async () => {
  const legacyHash = await bcrypt.hash('MigrateMe@2026!', 4);
  const user = await prisma.user.create({
    data: {
      name: 'Legacy User',
      email: 'legacy@jhoomrahi.test',
      password: legacyHash,
      role: 'STUDENT',
    },
  });

  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'legacy@jhoomrahi.test', password: 'MigrateMe@2026!' }),
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.data.csrfToken, 'Login should return csrfToken for cross-site Vercel <-> Render');

  const stored = users.find((u) => u.id === user.id);
  assert.ok(isArgon2Hash(stored.password), 'Stored password should have upgraded to Argon2id!');
});

// ---------------------------------------------------------------------------
// 2. CSRF / Origin / Referer Protection + RBAC + Public Role Masking
// ---------------------------------------------------------------------------
test('CSRF middleware blocks bad Origin/Referer & missing header on cookie auth; allows valid flows', async () => {
  // Fetch CSRF token
  const tokenRes = await fetch(`${baseUrl}/auth/csrf-token`);
  assert.equal(tokenRes.status, 200);
  const tokenBody = await tokenRes.json();
  const tokenCookies = parseSetCookies(tokenRes);
  assert.match(tokenBody.data.csrfToken, /^[a-f0-9]{64}$/);

  // Bad Origin rejected even without auth cookie (prevents login CSRF)
  const badOriginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil-attacker.example' },
    body: JSON.stringify({ email: 'a@b.com', password: 'x' }),
  });
  assert.equal(badOriginRes.status, 403);

  // Bad Referer rejected
  const badRefRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'https://evil-attacker.example/phish' },
    body: JSON.stringify({ email: 'a@b.com', password: 'x' }),
  });
  assert.equal(badRefRes.status, 403);

  // Cookie-authenticated browser mutation WITHOUT CSRF token or X-Requested-With -> 403
  const missingCsrfRes = await fetch(`${baseUrl}/pgs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://jhoomrahi.vercel.app',
      Cookie: 'accessToken=dummy_token_for_csrf_check',
    },
    body: JSON.stringify({}),
  });
  assert.equal(missingCsrfRes.status, 403);
  const missingBody = await missingCsrfRes.json();
  assert.match(missingBody.message, /CSRF/i);

  // Matching double-submit X-CSRF-Token passes CSRF middleware (reaches auth -> 401, not 403 CSRF)
  const validDoubleSubmitRes = await fetch(`${baseUrl}/pgs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://jhoomrahi.vercel.app',
      Cookie: `accessToken=invalid; ${tokenCookies.header}`,
      'X-CSRF-Token': tokenBody.data.csrfToken,
    },
    body: JSON.stringify({}),
  });
  assert.equal(validDoubleSubmitRes.status, 401);

  // Allowed Origin + X-Requested-With custom header passes CSRF middleware
  const validHeaderRes = await fetch(`${baseUrl}/pgs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://jhoomrahi.vercel.app',
      Cookie: 'accessToken=invalid',
      'X-Requested-With': 'JhoomRahi',
    },
    body: JSON.stringify({}),
  });
  assert.equal(validHeaderRes.status, 401);
});

test('RBAC prevents OWNER/STUDENT from accessing admin routes and masks public ADMIN role', async () => {
  const ownerPass = await hashPassword('OwnerPass@2026!');
  await prisma.user.create({
    data: { name: 'Owner Test', email: 'owner-rbac@jhoomrahi.test', password: ownerPass, role: 'OWNER' },
  });
  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner-rbac@jhoomrahi.test', password: 'OwnerPass@2026!' }),
  });
  const ownerCookie = parseSetCookies(loginRes).header;

  const statsRes = await fetch(`${baseUrl}/admin/stats`, { headers: { Cookie: ownerCookie } });
  assert.equal(statsRes.status, 403);
  const usersRes = await fetch(`${baseUrl}/admin/users`, { headers: { Cookie: ownerCookie } });
  assert.equal(usersRes.status, 403);
  assert.equal(sanitizePublicRole('ADMIN'), 'MEMBER');
});

// ---------------------------------------------------------------------------
// 3. XSS Sanitization & File Upload Magic-Byte Validation + WebP Conversion
// ---------------------------------------------------------------------------
test('XSS sanitizer strips script tags, event handlers, javascript: URIs, and __proto__', () => {
  assert.equal(sanitizeText('<script>alert(1)</script>Hello'), 'Hello');
  assert.equal(sanitizeText('<img src=x onerror=alert(1)>Safe'), 'Safe');
  assert.equal(sanitizeText('javascript:alert(1)hi'), 'alert(1)hi');
  const clean = sanitizeDeep({
    bio: 'Hi <b>there</b> <script>evil()</script>',
    password: '<not-touched>',
    email: 'test@example.com',
  });
  assert.equal(clean.bio, 'Hi there ');
  assert.equal(clean.password, '<not-touched>');
});

test('Upload security checks magic bytes, rejects SVG/spoofed files, and converts PNG to WebP', async () => {
  const realPng = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 99, g: 102, b: 241, alpha: 1 } },
  })
    .png()
    .toBuffer();

  assert.equal(detectImageMagicType(realPng), 'png');
  assert.equal(validateImageBuffer(realPng, { mime: 'image/png', filename: 'photo.png' }).detectedType, 'png');

  // Spoofed MIME (PNG bytes claimed as JPEG)
  assert.throws(() => validateImageBuffer(realPng, { mime: 'image/jpeg' }), /mismatch/i);
  // SVG rejected
  assert.throws(
    () => validateImageBuffer(Buffer.from('<svg onload=alert(1)></svg>'), { mime: 'image/svg+xml' }),
    /Unsupported/i
  );
  // Executable/text disguised as PNG
  assert.throws(() => validateImageBuffer(Buffer.from('MZfakeexe123456'), { mime: 'image/png' }), /magic bytes/i);

  const webpUri = await processImageValue(`data:image/png;base64,${realPng.toString('base64')}`);
  assert.ok(webpUri.startsWith('data:image/webp;base64,'), 'Expected WebP output data URI');
});

// ---------------------------------------------------------------------------
// 4. Redis Cache: Hit, Write Invalidation & Graceful Fallback
// ---------------------------------------------------------------------------
test('Redis cache serves MISS -> HIT, invalidates on write, and degrades gracefully on error', async () => {
  const mock = createMockRedis();
  setRedisClientForTesting(mock);

  // Discover cities cache MISS -> HIT
  const r1 = await fetch(`${baseUrl}/discover/cities`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('x-cache'), 'MISS');

  const r2 = await fetch(`${baseUrl}/discover/cities`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-cache'), 'HIT');

  // PGs list cache MISS -> HIT -> invalidate
  const p1 = await fetch(`${baseUrl}/pgs?limit=5`);
  assert.equal(p1.headers.get('x-cache'), 'MISS');
  const p2 = await fetch(`${baseUrl}/pgs?limit=5`);
  assert.equal(p2.headers.get('x-cache'), 'HIT');

  const deleted = await cacheInvalidatePattern('jr:pgs:*');
  assert.ok(deleted >= 1);
  const p3 = await fetch(`${baseUrl}/pgs?limit=5`);
  assert.equal(p3.headers.get('x-cache'), 'MISS');

  // Broken Redis falls back gracefully without crashing
  setRedisClientForTesting({
    status: 'ready',
    async get() { throw new Error('Redis timeout'); },
    async set() { throw new Error('Redis timeout'); },
    async ping() { throw new Error('Redis timeout'); },
  });
  const fallbackRes = await fetch(`${baseUrl}/discover/cities`);
  assert.equal(fallbackRes.status, 200);
  const status = await getCacheStatus();
  assert.equal(status.status, 'error');

  setRedisClientForTesting(null);
});

// ---------------------------------------------------------------------------
// 5. Brotli Compression, Pagination Caps & Rate Limiter Verification
// ---------------------------------------------------------------------------
test('Brotli compression returns Content-Encoding: br on large JSON responses', async () => {
  const bodyBuf = await new Promise((resolve, reject) => {
    const req = http.get(
      `${baseUrl}/pgs?limit=25`,
      { headers: { 'Accept-Encoding': 'br' } },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['content-encoding'], 'br');
        assert.match(String(res.headers['vary'] || ''), /accept-encoding/i);
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', reject);
  });

  const decoded = JSON.parse(zlib.brotliDecompressSync(bodyBuf).toString('utf8'));
  assert.equal(decoded.success, true);
  assert.equal(decoded.data.pgs.length, 25);
});

test('Pagination safely caps limit at 100 and returns metadata', async () => {
  assert.equal(MAX_PAGE_LIMIT, 100);
  assert.equal(getPaginationParams({ page: -5, limit: 9999 }).limit, 100);
  assert.equal(getPaginationParams({ page: -5, limit: 9999 }).page, 1);

  const overRes = await fetch(`${baseUrl}/pgs?limit=500`);
  assert.equal(overRes.status, 400);

  const validRes = await fetch(`${baseUrl}/pgs?page=1&limit=10`);
  const body = await validRes.json();
  assert.equal(body.pagination.limit, 10);
  assert.equal(body.pagination.total, 25);
  assert.equal(body.pagination.hasNextPage, true);
});

test('Per-route rate limiter returns 429 with RateLimit headers after threshold', async () => {
  const testApp = require('express')();
  testApp.get(
    '/limited',
    buildRateLimiter({ windowMs: 60000, max: 2, message: 'Rate limited.' }),
    (req, res) => res.json({ ok: true })
  );
  const srv = http.createServer(testApp);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${srv.address().port}/limited`;
  try {
    assert.equal((await fetch(u)).status, 200);
    assert.equal((await fetch(u)).status, 200);
    const blocked = await fetch(u);
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get('ratelimit-limit'));
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

// ---------------------------------------------------------------------------
// 6. Reliability: Request ID, Health Checks, P95 Metrics, Timeouts & Retries
// ---------------------------------------------------------------------------
test('Correlation Request ID, /health, /health/db, and P95 metrics endpoints work', async () => {
  const customId = 'req-phase2-trace-12345';
  const h = await fetch(`${baseUrl}/health`, { headers: { 'X-Request-Id': customId } });
  assert.equal(h.status, 200);
  assert.equal(h.headers.get('x-request-id'), customId);
  assert.ok(h.headers.get('x-response-time'));

  const dbOk = await fetch(`${baseUrl}/health/db`);
  assert.equal(dbOk.status, 200);
  const dbBody = await dbOk.json();
  assert.equal(dbBody.db.status, 'ok');
  assert.ok(typeof dbBody.db.latencyMs === 'number');

  forceDbFailure = true;
  try {
    const dbFail = await fetch(`${baseUrl}/health/db`);
    assert.equal(dbFail.status, 503);
  } finally {
    forceDbFailure = false;
  }

  const m = await fetch(`${baseUrl}/health/metrics`);
  assert.equal(m.status, 200);
  const mBody = await m.json();
  assert.ok(mBody.data.latency.p95Ms >= 0);
  assert.ok(mBody.data.totalRequests >= 3);
  assert.ok(Array.isArray(mBody.data.routes));

  const mAlias = await fetch(`${rootUrl}/metrics`);
  assert.equal(mAlias.status, 200);
});

test('Timeout and exponential backoff retry helpers handle transient failures', async () => {
  await assert.rejects(
    () => withTimeout(new Promise((r) => setTimeout(r, 200)), 30, 'SlowOp'),
    /timed out/i
  );

  let attempts = 0;
  const val = await retryWithBackoff(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const e = new Error('transient');
        e.status = 503;
        throw e;
      }
      return 'recovered';
    },
    { retries: 3, baseDelayMs: 10, maxDelayMs: 30 }
  );
  assert.equal(val, 'recovered');
  assert.equal(attempts, 3);

  let fetchCalls = 0;
  const res = await fetchWithRetry(
    'https://example.test/api',
    {},
    {
      retries: 2,
      baseDelayMs: 10,
      timeoutMs: 200,
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: fetchCalls >= 2, status: fetchCalls >= 2 ? 200 : 503 };
      },
    }
  );
  assert.equal(res.status, 200);
  assert.equal(fetchCalls, 2);
});

// ---------------------------------------------------------------------------
// 7. Static Verification: Schema Indexes & Frontend Lazy-Loading / Debounce
// ---------------------------------------------------------------------------
test('Prisma schema includes Phase 2 performance indexes and frontend imgs are lazy + async', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../prisma/schema.prisma'), 'utf8');
  assert.match(schema, /@@index\(\[moderationStatus, city, rent\]\)/);
  assert.match(schema, /@@index\(\[latitude, longitude\]\)/);
  assert.match(schema, /@@index\(\[status, updatedAt\]\)/);
  assert.match(schema, /@@index\(\[createdAt\]\)/);

  const apiJs = fs.readFileSync(path.join(__dirname, '../../assets/js/api.js'), 'utf8');
  assert.match(apiJs, /createDebouncedAbortableSearch/);
  assert.match(apiJs, /X-Requested-With/);
  assert.match(apiJs, /X-CSRF-Token/);

  const rootDir = path.join(__dirname, '../..');
  let missingLazy = 0;
  let missingDecode = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'backend'].includes(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(html|js)$/i.test(e.name)) {
        const txt = fs.readFileSync(full, 'utf8');
        for (const tag of txt.match(/<img\b[^>]*>/gi) || []) {
          if (!/\bloading\s*=/i.test(tag)) missingLazy += 1;
          if (!/\bdecoding\s*=/i.test(tag)) missingDecode += 1;
        }
      }
    }
  };
  walk(rootDir);
  assert.equal(missingLazy, 0, 'Every <img> must include loading="lazy"');
  assert.equal(missingDecode, 0, 'Every <img> must include decoding="async"');
});
