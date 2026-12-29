/**
 * Deployment integration tests: CORS whitelist, Helmet CORP, cross-site cookies,
 * self-registration privilege escalation guard, auth role propagation, and admin RBAC.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'deploy_test_jwt_secret_key_1234567890_abcdef';
process.env.BCRYPT_SALT_ROUNDS = '4';
process.env.CORS_ALLOWED_ORIGINS = 'https://preview.jhoomrahi.vercel.app';

const prisma = require('../src/config/db');
const {
  getBaseCookieOptions,
  setAuthCookies,
  clearAuthCookies,
} = require('../src/utils/jwt');

const users = [];
const sessions = [];
const uuid = () => crypto.randomUUID();

const selectUser = (u, select) => {
  if (!u) return null;
  if (!select) return { ...u };
  const out = {};
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = u[k];
  }
  return out;
};

prisma.$transaction = async (ops) => (typeof ops === 'function' ? ops(prisma) : Promise.all(ops));
prisma.user = {
  findUnique: async ({ where, select }) => {
    const u = users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
    return selectUser(u, select);
  },
  create: async ({ data, select }) => {
    // Enforce exact Prisma UserRole enum check so invalid roles like 'USER' fail immediately!
    const validRoles = ['STUDENT', 'PROFESSIONAL', 'OWNER', 'ADMIN'];
    if (!validRoles.includes(data.role)) {
      throw new Error(`Invalid Prisma UserRole enum value: ${data.role}`);
    }
    const u = {
      id: uuid(),
      isVerified: false,
      trustScore: 50,
      streakCount: 0,
      lastStreakDate: null,
      college: null,
      bio: null,
      interests: [],
      onboardingCompleted: false,
      isPrivate: false,
      showCity: true,
      showSaved: true,
      allowConnectionRequests: true,
      warningCount: 0,
      isBanned: false,
      banReason: null,
      createdAt: new Date(),
      ...data,
    };
    users.push(u);
    return selectUser(u, select);
  },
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
prisma.pG = { count: async () => 0 };
prisma.trip = { count: async () => 0 };
prisma.communityPost = { count: async () => 0 };
prisma.report = { count: async () => 0 };
prisma.chatSafetyEvent = { count: async () => 0 };

const app = require('../src/app');

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('CORS allows Vercel, localhost:5500, 127.0.0.1:5500, and env origins + sets CORP cross-origin', async () => {
  const allowed = [
    'https://jhoomrahi.vercel.app',
    'http://localhost:5500',
    'http://127.0.0.1:5500',
    'https://preview.jhoomrahi.vercel.app',
  ];
  for (const origin of allowed) {
    const res = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(res.status, 200, `Expected 200 for allowed origin ${origin}`);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
  }
});

test('CORS blocks unauthorized origins with 403', async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Origin: 'https://evil-attacker.example' },
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('cookie flags match production (cross-site) vs local dev and clearAuthCookies uses identical options', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevRender = process.env.RENDER;

  try {
    // Production / Render
    process.env.NODE_ENV = 'production';
    delete process.env.RENDER;
    const prodOpts = getBaseCookieOptions();
    assert.deepEqual(prodOpts, { httpOnly: true, secure: true, sameSite: 'none', path: '/' });

    const setCalls = [];
    const clearCalls = [];
    const fakeRes = {
      cookie: (name, val, opts) => setCalls.push({ name, opts }),
      clearCookie: (name, opts) => clearCalls.push({ name, opts }),
    };
    setAuthCookies(fakeRes, 'a', 'r');
    clearAuthCookies(fakeRes);
    assert.equal(setCalls.length, 2);
    assert.equal(clearCalls.length, 2);
    for (const c of clearCalls) {
      assert.deepEqual(c.opts, prodOpts);
    }

    // Local development
    process.env.NODE_ENV = 'development';
    delete process.env.RENDER;
    const devOpts = getBaseCookieOptions();
    assert.deepEqual(devOpts, { httpOnly: true, secure: false, sameSite: 'lax', path: '/' });

    // RENDER=true forces cross-site flags even if NODE_ENV !== production
    process.env.RENDER = 'true';
    assert.deepEqual(getBaseCookieOptions(), { httpOnly: true, secure: true, sameSite: 'none', path: '/' });
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = prevRender;
  }
});

test('register cannot self-assign ADMIN/SUPERADMIN and omitted role defaults to valid STUDENT enum', async () => {
  const basePayload = {
    name: 'Privilege Tester',
    password: 'StrongPassword@123',
    securityQuestion1: 'What was your first school?',
    securityAnswer1: 'Delhi Public',
    securityQuestion2: 'What is your hometown?',
    securityAnswer2: 'Jaipur',
  };

  const adminAttempt = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, email: 'hacker1@example.com', role: 'ADMIN' }),
  });
  assert.equal(adminAttempt.status, 400);

  const superAdminAttempt = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, email: 'hacker2@example.com', role: 'SUPERADMIN' }),
  });
  assert.equal(superAdminAttempt.status, 400);

  // Valid signup with omitted role -> must default to valid Prisma enum 'STUDENT' (NOT 'USER')
  const validSignup = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, email: 'student1@example.com' }),
  });
  assert.equal(validSignup.status, 201);
  const body = await validSignup.json();
  assert.equal(body.data.user.role, 'STUDENT');
  assert.equal(body.data.user.isBanned, false);
});

test('login, refresh, and me return role & safety fields; admin routes enforce RBAC', async () => {
  const studentEmail = 'rbac-student@example.com';
  const adminEmail = 'rbac-admin@example.com';
  const pwHash = await bcrypt.hash('TestPass@1234', 4);

  users.push(
    {
      id: uuid(), name: 'Student User', email: studentEmail, password: pwHash, role: 'STUDENT',
      isVerified: false, isBanned: false, banReason: null, isPrivate: false, showCity: true, allowConnectionRequests: true,
    },
    {
      id: uuid(), name: 'Admin User', email: adminEmail, password: pwHash, role: 'ADMIN',
      isVerified: true, isBanned: false, banReason: null, isPrivate: false, showCity: true, allowConnectionRequests: true,
    }
  );

  // Unauthenticated admin access -> 401
  const anonAdmin = await fetch(`${baseUrl}/admin/stats`);
  assert.equal(anonAdmin.status, 401);

  const extractCookies = (res) =>
    (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')])
      .filter(Boolean)
      .map((c) => c.split(';')[0])
      .join('; ');

  // Student login -> /me -> /refresh -> /admin/stats (403)
  const stuLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: studentEmail, password: 'TestPass@1234' }),
  });
  assert.equal(stuLogin.status, 200);
  const stuBody = await stuLogin.json();
  assert.equal(stuBody.data.user.role, 'STUDENT');
  assert.equal(stuBody.data.user.allowConnectionRequests, true);
  const stuCookie = extractCookies(stuLogin);

  const stuMe = await fetch(`${baseUrl}/auth/me`, { headers: { Cookie: stuCookie } });
  assert.equal(stuMe.status, 200);
  assert.equal((await stuMe.json()).data.user.role, 'STUDENT');

  const stuRefresh = await fetch(`${baseUrl}/auth/refresh`, { method: 'POST', headers: { Cookie: stuCookie } });
  assert.equal(stuRefresh.status, 200);
  assert.equal((await stuRefresh.json()).data.user.role, 'STUDENT');

  const stuAdmin = await fetch(`${baseUrl}/admin/stats`, { headers: { Cookie: stuCookie } });
  assert.equal(stuAdmin.status, 403);

  // Admin login -> /me -> /admin/stats (200)
  const admLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: 'TestPass@1234' }),
  });
  assert.equal(admLogin.status, 200);
  const admBody = await admLogin.json();
  assert.equal(admBody.data.user.role, 'ADMIN');
  const admCookie = extractCookies(admLogin);

  const admMe = await fetch(`${baseUrl}/auth/me`, { headers: { Cookie: admCookie } });
  assert.equal((await admMe.json()).data.user.role, 'ADMIN');

  const admStats = await fetch(`${baseUrl}/admin/stats`, { headers: { Cookie: admCookie } });
  assert.equal(admStats.status, 200);
});
