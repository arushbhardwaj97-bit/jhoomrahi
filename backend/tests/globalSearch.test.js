/**
 * Global Search Feature Verification Suite:
 * - Validation & sanitization (min 2, max 100, XSS/SQL metachar stripping, type enum)
 * - SQL migration & parameterized Prisma.sql index checks (no ILIKE / no regex)
 * - Typo tolerance ("roomate" -> "roommate") & fuzzy fallback indicator
 * - Ranking order (exact > prefix > partial/word > fuzzy trigram similarity)
 * - Pagination hard cap (20/page) & accurate metadata
 * - Privacy (showCity/isPrivate), UserBlock filtering, moderation status, ADMIN masking
 * - Grouped suggestions shape & entity navigation URLs
 * - Frontend wiring across all 20 main pages
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'global_search_test_jwt_secret_1234567890_xyz';
process.env.RATE_LIMIT_MAX_REQUESTS = '500';
process.env.SEARCH_RATE_LIMIT_MAX_REQUESTS = '500';
process.env.CORS_ALLOWED_ORIGINS = 'https://jhoomrahi.vercel.app';
delete process.env.REDIS_URL;

const prisma = require('../src/config/db');
const { generateAccessToken } = require('../src/utils/jwt');
const {
  sanitizeSearchQuery,
  buildPrefixTsQuery,
  getSearchPagination,
  buildSearchResultUrl,
  trigramSimilarity,
  computeSearchRank,
  buildGroupedSuggestions,
  sanitizeSearchRow,
  MAX_SEARCH_LIMIT,
} = require('../src/utils/searchUtils');

const uuid = () => crypto.randomUUID();

// Track captured SQL statements + bound values for parameterization & index audits
let capturedSql = [];
let capturedBlocks = [];
const mockUsers = [
  {
    id: 'user-admin-1',
    name: 'Aarav Sharma',
    avatar: 'https://example.com/aarav.jpg',
    role: 'ADMIN',
    city: 'Bengaluru',
    college: 'RVCE',
    bio: 'Platform moderator and tech enthusiast',
    isVerified: true,
    trustScore: 99,
    isPrivate: false,
    showCity: true,
    isBanned: false,
    updatedAt: new Date('2026-12-20T10:00:00Z'),
  },
  {
    id: 'user-private-2',
    name: 'Meera Nair',
    avatar: null,
    role: 'STUDENT',
    city: 'SecretCity',
    college: 'IISc',
    bio: 'Super private bio text',
    isVerified: false,
    trustScore: 70,
    isPrivate: true,
    showCity: false,
    isBanned: false,
    updatedAt: new Date('2026-12-19T10:00:00Z'),
  },
  {
    id: 'user-blocked-3',
    name: 'Blocked Person',
    avatar: null,
    role: 'STUDENT',
    city: 'Bengaluru',
    college: 'MIT',
    bio: 'Should be excluded when blocked',
    isVerified: false,
    trustScore: 40,
    isPrivate: false,
    showCity: true,
    isBanned: false,
    updatedAt: new Date('2026-12-18T10:00:00Z'),
  },
];

const mockPGs = [
  {
    id: 'pg-1',
    title: 'Koramangala',
    tagline: 'Exact title PG match',
    type: 'PG / Co-Living',
    city: 'Bengaluru',
    area: 'Koramangala',
    rent: 12000,
    images: ['https://example.com/pg1.jpg'],
    description: 'Verified student PG near Sony Signal',
    isVerified: true,
    rating: 4.8,
    ownerId: 'user-admin-1',
    moderationStatus: 'APPROVED',
    updatedAt: new Date('2026-12-21T10:00:00Z'),
  },
  {
    id: 'pg-2',
    title: 'Koramangala Nest',
    tagline: 'Prefix match PG',
    type: 'Shared Flat',
    city: 'Bengaluru',
    area: 'HSR Layout',
    rent: 14000,
    images: [],
    description: 'Spacious 2BHK with WiFi',
    isVerified: true,
    rating: 4.5,
    ownerId: 'user-admin-1',
    moderationStatus: 'APPROVED',
    updatedAt: new Date('2026-12-20T10:00:00Z'),
  },
  {
    id: 'pg-3',
    title: 'Sunlit Co-Living',
    tagline: 'Modern rooms near Koramangala metro',
    type: 'Student PG',
    city: 'Bengaluru',
    area: 'BTM',
    rent: 9500,
    images: [],
    description: 'Peaceful stay with roommate community',
    isVerified: false,
    rating: 4.1,
    ownerId: 'user-admin-1',
    moderationStatus: 'APPROVED',
    updatedAt: new Date('2026-12-19T10:00:00Z'),
  },
];

const mockRoommates = [
  {
    id: 'rm-1',
    userId: 'user-admin-1',
    city: 'Bengaluru',
    budget: 11000,
    sleepHabit: 'night_owl',
    foodHabit: 'pure_veg',
    cleanliness: 'daily_tidy',
    hasFlat: true,
    bio: 'Looking for a chill roommate near Koramangala',
    userName: 'Aarav Sharma',
    userAvatar: null,
    userIsVerified: true,
    showCity: true,
    isPrivate: false,
    role: 'ADMIN',
    moderationStatus: 'APPROVED',
    updatedAt: new Date('2026-12-22T10:00:00Z'),
  },
];

const mockTrips = [
  {
    id: 'trip-1',
    title: 'Manali Winter Squad',
    destination: 'Manali',
    originCity: 'Delhi',
    startDate: new Date('2027-01-15T06:00:00Z'),
    budget: 6500,
    vibe: 'Adventure',
    description: 'Snow trek and cafe hopping trip',
    coverImage: null,
    totalSlots: 6,
    hostId: 'user-admin-1',
    hostIsVerified: true,
    moderationStatus: 'APPROVED',
    updatedAt: new Date('2026-12-20T12:00:00Z'),
  },
];

const mockCommunities = [
  {
    id: 'comm-1',
    name: 'Bengaluru Roommates & Stays',
    category: 'City Chapter',
    city: 'Bengaluru',
    description: 'Verified flatmate & PG seekers in Koramangala and HSR',
    avatar: null,
    coverImg: null,
    membersCount: 420,
    updatedAt: new Date('2026-12-22T08:00:00Z'),
  },
];

const authUser = {
  id: 'viewer-1',
  name: 'Viewer User',
  email: 'viewer@jhoomrahi.test',
  role: 'STUDENT',
  isVerified: true,
  trustScore: 80,
  isBanned: false,
  banReason: null,
};
const authSessionId = 'session-viewer-1';

// Helper to match rows with JS trigram + substring simulation of PG tsvector + pg_trgm
function simulateSearch(sqlText, values) {
  const isCount = /SELECT\s+COUNT\(\*\)/i.test(sqlText);
  const qVal = values.find((v) => typeof v === 'string' && !v.includes(':*') && !v.startsWith('0.')) || '';
  const qLower = String(qVal).toLowerCase().trim();
  const excludedArr = values.find((v) => Array.isArray(v)) || [];
  const excludedSet = new Set(excludedArr);
  const numericParams = values.filter((v) => typeof v === 'number');
  const limitVal = !isCount && numericParams.length >= 2 ? numericParams[numericParams.length - 2] : 200;
  const offsetVal = !isCount && numericParams.length >= 2 ? numericParams[numericParams.length - 1] : 0;
  const paginate = (rows) => rows.slice(offsetVal, offsetVal + limitVal);

  const matchAndScore = (primary, doc) => {
    const pLower = String(primary || '').toLowerCase();
    const dLower = String(doc || '').toLowerCase();
    const words = dLower.split(/\s+/).filter(Boolean);
    const maxWs = Math.max(...words.map((w) => trigramSimilarity(qLower, w)), 0);
    const sim = trigramSimilarity(qLower, pLower);
    const isExact = pLower === qLower;
    const isPrefix = pLower.startsWith(qLower);
    const isFulltext = dLower.includes(qLower);
    const isFuzzy = maxWs >= 0.42 || sim >= 0.25;
    if (!isExact && !isPrefix && !isFulltext && !isFuzzy) return null;
    const rank = computeSearchRank({
      query: qLower,
      primaryText: pLower,
      secondaryText: dLower,
      tsRank: isFulltext ? 0.4 : 0,
      wordSimilarity: maxWs,
      similarity: sim,
    });
    return { isExact, isPrefix, isFulltext, score: rank.score };
  };

  if (/FROM\s+"User"\s+u/i.test(sqlText)) {
    const rows = mockUsers
      .filter((u) => !u.isBanned && !excludedSet.has(u.id))
      .map((u) => {
        const publicDoc = [u.name, u.showCity ? u.city : '', u.college, u.isPrivate ? '' : u.bio].join(' ');
        const m = matchAndScore(u.name, publicDoc);
        if (!m) return null;
        return {
          ...u,
          role: ['ADMIN', 'SUPERADMIN'].includes(String(u.role).toUpperCase()) ? 'MEMBER' : u.role,
          city: u.showCity ? u.city : null,
          bio: u.isPrivate ? null : u.bio,
          ...m,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return isCount ? [{ total: rows.length }] : paginate(rows);
  }

  if (/FROM\s+"PG"\s+p/i.test(sqlText)) {
    const rows = mockPGs
      .filter((p) => p.moderationStatus === 'APPROVED' && !excludedSet.has(p.ownerId))
      .map((p) => {
        const doc = [p.title, p.tagline, p.type, p.city, p.area, p.description].join(' ');
        const m = matchAndScore(p.title, doc);
        if (!m) return null;
        return { ...p, ...m };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return isCount ? [{ total: rows.length }] : paginate(rows);
  }

  if (/FROM\s+"RoommateProfile"\s+r/i.test(sqlText)) {
    const rows = mockRoommates
      .filter((r) => r.moderationStatus === 'APPROVED' && !excludedSet.has(r.userId))
      .map((r) => {
        const doc = [r.userName, r.city, r.bio, r.sleepHabit, r.foodHabit, r.cleanliness].join(' ');
        const m = matchAndScore(r.userName, doc);
        if (!m) return null;
        return {
          ...r,
          role: ['ADMIN', 'SUPERADMIN'].includes(String(r.role).toUpperCase()) ? 'MEMBER' : r.role,
          ...m,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return isCount ? [{ total: rows.length }] : paginate(rows);
  }

  if (/FROM\s+"Trip"\s+t/i.test(sqlText)) {
    const rows = mockTrips
      .filter((t) => t.moderationStatus === 'APPROVED' && !excludedSet.has(t.hostId))
      .map((t) => {
        const doc = [t.title, t.destination, t.originCity, t.vibe, t.description].join(' ');
        const m = matchAndScore(t.title, doc);
        if (!m) return null;
        return { ...t, ...m };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return isCount ? [{ total: rows.length }] : paginate(rows);
  }

  if (/FROM\s+"Community"\s+c/i.test(sqlText)) {
    const rows = mockCommunities
      .map((c) => {
        const doc = [c.name, c.category, c.city, c.description].join(' ');
        const m = matchAndScore(c.name, doc);
        if (!m) return null;
        return { ...c, ...m };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    return isCount ? [{ total: rows.length }] : paginate(rows);
  }

  return isCount ? [{ total: 0 }] : [];
}

prisma.$executeRaw = async (query) => {
  const sqlText = query?.strings ? query.strings.join('?') : String(query);
  capturedSql.push({ type: 'execute', sql: sqlText, values: query?.values || [] });
  return 1;
};
prisma.$queryRaw = async (query) => {
  const sqlText = query?.strings ? query.strings.join('?') : String(query);
  const values = query?.values || [];
  capturedSql.push({ type: 'query', sql: sqlText, values });
  return simulateSearch(sqlText, values);
};
prisma.$transaction = async (fn) => {
  if (typeof fn === 'function') return fn(prisma);
  return Promise.all(fn);
};
prisma.userBlock = {
  findMany: async ({ where }) => {
    const uid = where?.OR?.[0]?.blockerId;
    return capturedBlocks.filter((b) => b.blockerId === uid || b.blockedId === uid);
  },
};
prisma.session = {
  findUnique: async ({ where }) => {
    if (where.id === authSessionId) {
      return { id: authSessionId, userId: authUser.id, lastActiveAt: new Date(), user: authUser };
    }
    return null;
  },
  update: async () => ({}),
};

const app = require('../src/app');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test.beforeEach(() => {
  capturedSql = [];
  capturedBlocks = [];
});

test('1. Query sanitization & validation (min 2, max 100, XSS/SQL stripping, type enum)', async () => {
  assert.equal(sanitizeSearchQuery('<script>alert(1)</script>Koramangala'), 'Koramangala');
  assert.equal(sanitizeSearchQuery("pg%' OR 1=1;--"), 'pg OR 1 1');
  assert.equal(sanitizeSearchQuery('  hello   world  '), 'hello world');
  assert.equal(sanitizeSearchQuery('a'.repeat(150)).length, 100);
  assert.equal(buildPrefixTsQuery('Koramangala & PG:*'), 'koramangala:* & pg:*');

  // Missing q
  const rMissing = await fetch(`${baseUrl}/search`);
  assert.equal(rMissing.status, 400);

  // Too short (< 2)
  const rShort = await fetch(`${baseUrl}/search?q=a`);
  assert.equal(rShort.status, 400);

  // Symbols only (sanitizes to empty -> 400)
  const rSym = await fetch(`${baseUrl}/search?q=${encodeURIComponent('!!!%%%')}`);
  assert.equal(rSym.status, 400);

  // Invalid type
  const rType = await fetch(`${baseUrl}/search?q=koramangala&type=hacked`);
  assert.equal(rType.status, 400);
});

test('2. SQL migration & query index safety (pg_trgm + tsvector GIN, zero ILIKE/regex)', async () => {
  const migrationPath = path.join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261230010000_phase4_global_search_indexes',
    'migration.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pg_trgm;/i);
  assert.match(sql, /gin_trgm_ops/i);
  assert.match(sql, /to_tsvector\('english'/i);
  for (const table of ['"User"', '"PG"', '"RoommateProfile"', '"Trip"', '"Community"']) {
    assert.ok(sql.includes(`ON ${table} USING GIN`), `Expected GIN index for ${table}`);
  }

  // Trigger real endpoint and audit captured SQL
  const res = await fetch(`${baseUrl}/search?q=koramangala&type=all`);
  assert.equal(res.status, 200);
  const allSql = capturedSql.map((c) => c.sql).join('\n');

  assert.match(allSql, /set_config\('pg_trgm\.similarity_threshold'/i);
  assert.match(allSql, /to_tsvector\('english'/i);
  assert.match(allSql, /plainto_tsquery\('english'/i);
  assert.match(allSql, /word_similarity\(/i);
  assert.match(allSql, /similarity\(/i);
  assert.match(allSql, /<%/);
  assert.match(allSql, /moderationStatus"\s*=\s*'APPROVED'/i);
  assert.match(allSql, /isBanned"\s*=\s*false/i);
  assert.doesNotMatch(allSql, /\bILIKE\b/i, 'Search queries must not use ILIKE');
  assert.doesNotMatch(allSql, /~\*/, 'Search queries must not use regex ~*');
  // Raw user input must be parameterized, never concatenated into SQL string literal
  assert.doesNotMatch(allSql, /'koramangala'/i);
});

test('3. Typo tolerance ("roomate" finds "roommate") & fuzzy match flag', async () => {
  assert.ok(trigramSimilarity('roomate', 'roommate') >= 0.65, 'roomate should match roommate closely');
  assert.ok(trigramSimilarity('manli', 'manali') >= 0.4, 'manli should match manali');

  const res = await fetch(`${baseUrl}/search?q=roomate&type=all`);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.success, true);
  assert.ok(body.data.results.length >= 1, 'Expected typo-tolerant results for "roomate"');
  assert.ok(
    body.data.results.some((r) => r.entityType === 'roommate' || r.entityType === 'community' || r.entityType === 'pg'),
    'Expected roommate/related entities to match typo query'
  );
  assert.equal(body.data.hasFuzzyMatches, true);
});

test('4. Ranking order: exact match > prefix match > partial/word match > fuzzy similarity', () => {
  const exact = computeSearchRank({ query: 'koramangala', primaryText: 'Koramangala', tsRank: 0.5 });
  const prefix = computeSearchRank({ query: 'koramangala', primaryText: 'Koramangala Nest', tsRank: 0.5 });
  const partial = computeSearchRank({
    query: 'koramangala',
    primaryText: 'Sunlit Co-Living',
    secondaryText: 'near Koramangala metro',
    tsRank: 0.3,
  });
  const fuzzy = computeSearchRank({
    query: 'koramangla',
    primaryText: 'Koramangala Residency',
    tsRank: 0,
  });

  assert.equal(exact.matchTier, 'exact');
  assert.equal(prefix.matchTier, 'prefix');
  assert.ok(exact.score > prefix.score, 'exact must outrank prefix');
  assert.ok(prefix.score > partial.score, 'prefix must outrank partial');
  assert.ok(partial.score > fuzzy.score, 'partial must outrank fuzzy');
});

test('5. Pagination hard max 20/page & accurate metadata', async () => {
  assert.equal(MAX_SEARCH_LIMIT, 20);
  assert.equal(getSearchPagination({ page: 0, limit: 999 }).limit, 20);
  assert.equal(getSearchPagination({ page: -2, limit: 50 }).page, 1);

  const overRes = await fetch(`${baseUrl}/search?q=koramangala&limit=21`);
  assert.equal(overRes.status, 400);

  const okRes = await fetch(`${baseUrl}/search?q=koramangala&type=pgs&page=1&limit=2`);
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.pagination.page, 1);
  assert.equal(body.pagination.limit, 2);
  assert.equal(body.pagination.total, 3);
  assert.equal(body.pagination.totalPages, 2);
  assert.equal(body.pagination.hasNextPage, true);
  assert.equal(body.data.results.length, 2);
  // Exact title match "Koramangala" should come first
  assert.equal(body.data.results[0].title, 'Koramangala');
});

test('6. Privacy, UserBlock filtering & public ADMIN role masking', async () => {
  // Verify sanitizeSearchRow defense-in-depth
  const masked = sanitizeSearchRow({
    id: 'u1',
    entityType: 'user',
    title: 'Admin User',
    role: 'ADMIN',
    city: 'Hidden',
    showCity: false,
    isPrivate: true,
    snippet: 'Private bio',
    password: 'secret',
    email: 'admin@example.com',
  });
  assert.equal(masked.role, 'MEMBER');
  assert.equal(masked.city, null);
  assert.equal(masked.snippet, null);
  assert.equal('password' in masked, false);
  assert.equal('email' in masked, false);

  // Anonymous search for Aarav (role ADMIN in DB) must NEVER expose ADMIN
  const anonRes = await fetch(`${baseUrl}/search?q=Aarav&type=users`);
  assert.equal(anonRes.status, 200);
  const anonText = await anonRes.text();
  const anonBody = JSON.parse(anonText);
  assert.equal(anonBody.data.results[0].role, 'MEMBER');
  assert.doesNotMatch(anonText, /"role"\s*:\s*"ADMIN"/i);

  // Private user city must not be discoverable or leaked
  const privRes = await fetch(`${baseUrl}/search?q=SecretCity&type=users`);
  const privBody = await privRes.json();
  assert.equal(privBody.data.results.length, 0);

  // Authenticated viewer with block on user-blocked-3 excludes them via bound parameter
  capturedBlocks = [{ blockerId: authUser.id, blockedId: 'user-blocked-3' }];
  const token = generateAccessToken(authUser, authSessionId);
  const authRes = await fetch(`${baseUrl}/search?q=Blocked&type=users`, {
    headers: { Cookie: `accessToken=${token}` },
  });
  assert.equal(authRes.status, 200);
  assert.equal(authRes.headers.get('x-cache'), 'BYPASS');
  const authBody = await authRes.json();
  assert.equal(authBody.data.results.some((u) => u.id === 'user-blocked-3'), false);
  assert.ok(
    capturedSql.some((c) => Array.isArray(c.values) && c.values.some((v) => Array.isArray(v) && v.includes('user-blocked-3'))),
    'Expected blocked user ID to be passed as bound SQL parameter'
  );
});

test('7. Grouped suggestions shape & navigation URLs', async () => {
  assert.equal(buildSearchResultUrl('user', 'u1'), 'user.html?id=u1');
  assert.equal(buildSearchResultUrl('pg', 'p1'), 'stay/detail.html?id=p1');
  assert.equal(buildSearchResultUrl('roommate', 'u2'), 'user.html?id=u2');
  assert.equal(buildSearchResultUrl('trip', 't1'), 'travel/detail.html?id=t1');
  assert.equal(buildSearchResultUrl('community', 'c1'), 'community.html?id=c1');

  const res = await fetch(`${baseUrl}/search?q=Bengaluru&type=all`);
  assert.equal(res.status, 200);
  const body = await res.json();

  for (const key of ['users', 'pgs', 'roommates', 'trips', 'communities']) {
    assert.ok(Array.isArray(body.data.suggestions[key]), `Missing suggestion group ${key}`);
    assert.ok(body.data.suggestions[key].length <= 5, `Group ${key} exceeded 5 items`);
  }
  assert.ok(body.data.counts && typeof body.data.counts === 'object');

  // Verify buildGroupedSuggestions caps at 5 per group
  const many = Array.from({ length: 9 }, (_, i) => ({
    id: `pg-${i}`,
    entityType: 'pg',
    title: `PG ${i}`,
  }));
  const grouped = buildGroupedSuggestions(many, 5);
  assert.equal(grouped.pgs.length, 5);
});

test('8. Frontend global search script wired cleanly across all 20 main pages', () => {
  const rootDir = path.join(__dirname, '..', '..');
  const pages = [
    'index.html',
    'dashboard.html',
    'chat.html',
    'profile.html',
    'community.html',
    'user.html',
    'admin.html',
    'stay/browse.html',
    'stay/detail.html',
    'stay/post.html',
    'stay/roommate-match.html',
    'travel/browse.html',
    'travel/calendar.html',
    'travel/detail.html',
    'travel/post.html',
    'discover/city.html',
    'discover/detail.html',
    'discover/food.html',
    'discover/fun.html',
    'discover/places.html',
  ];

  for (const rel of pages) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.match(content, /global-search\.js/, `${rel} must load global-search.js`);
  }

  const gsJs = fs.readFileSync(path.join(rootDir, 'assets', 'js', 'global-search.js'), 'utf8');
  assert.match(gsJs, /DEBOUNCE_MS\s*=\s*300/);
  assert.match(gsJs, /AbortController/);
  assert.match(gsJs, /ArrowDown/);
  assert.match(gsJs, /ArrowUp/);
  assert.match(gsJs, /Escape/);
  assert.match(gsJs, /No matches — try similar keywords/);
  assert.match(gsJs, /searchParams\.set\("q"/);
});
