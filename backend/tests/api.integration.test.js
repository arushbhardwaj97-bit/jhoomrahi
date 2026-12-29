/**
 * Full Express API integration tests using Node 24's built-in test runner
 * and a stateful in-memory Prisma double (zero external DB required).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_for_integration_suite_1234567890';
process.env.MAX_CHAT_WARNINGS = '3';
delete process.env.GOOGLE_MAPS_API_KEY;

const prisma = require('../src/config/db');
const { generateAccessToken } = require('../src/utils/jwt');

// ---------------------------------------------------------------------------
// Stateful In-Memory Prisma Store
// ---------------------------------------------------------------------------
const uuid = () => crypto.randomUUID();
const store = {
  users: [],
  sessions: [],
  pgs: [],
  roommates: [],
  trips: [],
  communities: [],
  communityPosts: [],
  connections: [],
  chats: [],
  messages: [],
  userBlocks: [],
  reports: [],
  notifications: [],
  chatSafetyEvents: [],
  cities: [],
  places: [],
};

const pickSelect = (obj, select) => {
  if (!obj) return null;
  if (!select) return { ...obj };
  const out = {};
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = obj[k];
    else if (v && typeof v === 'object') {
      if (k === 'user' && obj.user) out[k] = pickSelect(obj.user, v.select);
      else if (k === '_count') out[k] = obj._count;
      else out[k] = obj[k];
    }
  }
  return out;
};

const matchText = (val, cond) => {
  if (!cond) return true;
  if (typeof cond === 'string') return val === cond;
  if (typeof cond === 'object') {
    if (cond.equals !== undefined) {
      return cond.mode === 'insensitive'
        ? String(val || '').toLowerCase() === String(cond.equals).toLowerCase()
        : val === cond.equals;
    }
    if (cond.contains !== undefined) {
      return cond.mode === 'insensitive'
        ? String(val || '').toLowerCase().includes(String(cond.contains).toLowerCase())
        : String(val || '').includes(String(cond.contains));
    }
    if (cond.has !== undefined) return Array.isArray(val) && val.includes(cond.has);
    if (cond.in !== undefined) return cond.in.includes(val);
    if (cond.notIn !== undefined) return !cond.notIn.includes(val);
    if (cond.not !== undefined) return val !== cond.not;
    if (cond.gte !== undefined && !(val >= cond.gte)) return false;
    if (cond.lte !== undefined && !(val <= cond.lte)) return false;
    return true;
  }
  return val === cond;
};

const matchesWhere = (item, where = {}) => {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') {
      if (!v.some((clause) => matchesWhere(item, clause))) return false;
    } else if (k === 'AND') {
      if (!v.every((clause) => matchesWhere(item, clause))) return false;
    } else if (k === 'participants') {
      if (v.some?.id) {
        if (!Array.isArray(item.participantIds) || !item.participantIds.includes(v.some.id)) return false;
      }
    } else if (k === 'savedBy') {
      if (v.some?.id && !(item.savedByIds || []).includes(v.some.id)) return false;
    } else if (!matchText(item[k], v)) {
      return false;
    }
  }
  return true;
};

const { PUBLIC_USER_SELECT } = require('../src/utils/userSelect');

const enrichPublicUser = (id) => {
  const u = store.users.find((x) => x.id === id);
  return u ? pickSelect(u, PUBLIC_USER_SELECT) : null;
};
const enrichUser = (id) => store.users.find((u) => u.id === id) || null;
const attachPG = (pg) => pg && { ...pg, owner: enrichPublicUser(pg.ownerId) };
const attachRoommate = (r) => r && { ...r, user: enrichPublicUser(r.userId) };
const attachTrip = (t) =>
  t && {
    ...t,
    host: enrichPublicUser(t.hostId),
    participants: (t.participantIds || []).map(enrichPublicUser).filter(Boolean),
    _count: { participants: (t.participantIds || []).length },
  };
const attachConn = (c) =>
  c && {
    ...c,
    sender: enrichPublicUser(c.senderId),
    receiver: enrichPublicUser(c.receiverId),
  };
const attachChat = (ch) =>
  ch && {
    ...ch,
    participants: (ch.participantIds || []).map(enrichPublicUser).filter(Boolean),
  };
const attachPost = (p) =>
  p && {
    ...p,
    author: enrichPublicUser(p.authorId),
    community: store.communities.find((c) => c.id === p.communityId) || null,
  };

function installMockPrisma() {
  prisma.$transaction = async (arg) => {
    if (typeof arg === 'function') return arg(prisma);
    return Promise.all(arg);
  };

  prisma.session = {
    findUnique: async ({ where }) => {
      const s = store.sessions.find((x) => x.id === where.id);
      if (!s) return null;
      return { ...s, user: enrichUser(s.userId) };
    },
    update: async ({ where, data }) => {
      const s = store.sessions.find((x) => x.id === where.id);
      if (s) Object.assign(s, data);
      return s;
    },
  };

  prisma.user = {
    findUnique: async ({ where, select }) => {
      const u = store.users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
      return u ? pickSelect(u, select) : null;
    },
    findMany: async ({ where, take, select }) => {
      let rows = store.users.filter((u) => matchesWhere(u, where));
      if (take) rows = rows.slice(0, take);
      return rows.map((u) => pickSelect(u, select));
    },
    count: async ({ where } = {}) => store.users.filter((u) => matchesWhere(u, where)).length,
    update: async ({ where, data, select }) => {
      const u = store.users.find((x) => x.id === where.id);
      if (!u) throw new Error('User not found');
      Object.assign(u, data, { updatedAt: new Date() });
      return select ? pickSelect(u, select) : { ...u };
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const u of store.users) {
        if (matchesWhere(u, where)) {
          Object.assign(u, data);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.userBlock = {
    findFirst: async ({ where }) => store.userBlocks.find((b) => matchesWhere(b, where)) || null,
    findUnique: async ({ where }) => {
      const { blockerId, blockedId } = where.blockerId_blockedId;
      return store.userBlocks.find((b) => b.blockerId === blockerId && b.blockedId === blockedId) || null;
    },
    findMany: async ({ where }) =>
      store.userBlocks
        .filter((b) => matchesWhere(b, where))
        .map((b) => ({ ...b, blocked: enrichUser(b.blockedId) })),
    create: async ({ data }) => {
      const b = { id: uuid(), createdAt: new Date(), ...data };
      store.userBlocks.push(b);
      return b;
    },
    delete: async ({ where }) => {
      const idx = store.userBlocks.findIndex((b) => b.id === where.id);
      if (idx >= 0) return store.userBlocks.splice(idx, 1)[0];
      return null;
    },
  };

  prisma.connection = {
    findMany: async ({ where }) => store.connections.filter((c) => matchesWhere(c, where)).map(attachConn),
    findFirst: async ({ where }) => store.connections.find((c) => matchesWhere(c, where)) || null,
    findUnique: async ({ where }) => store.connections.find((c) => c.id === where.id) || null,
    count: async ({ where } = {}) => store.connections.filter((c) => matchesWhere(c, where)).length,
    create: async ({ data }) => {
      const c = { id: uuid(), createdAt: new Date(), updatedAt: new Date(), ...data };
      store.connections.push(c);
      return attachConn(c);
    },
    update: async ({ where, data }) => {
      const c = store.connections.find((x) => x.id === where.id);
      Object.assign(c, data, { updatedAt: new Date() });
      return attachConn(c);
    },
    delete: async ({ where }) => {
      const idx = store.connections.findIndex((c) => c.id === where.id);
      if (idx >= 0) return store.connections.splice(idx, 1)[0];
      return null;
    },
    deleteMany: async ({ where }) => {
      const before = store.connections.length;
      store.connections = store.connections.filter((c) => !matchesWhere(c, where));
      return { count: before - store.connections.length };
    },
  };

  prisma.pG = {
    findMany: async ({ where, skip = 0, take = 50 } = {}) =>
      store.pgs.filter((p) => matchesWhere(p, where)).slice(skip, skip + take).map(attachPG),
    findUnique: async ({ where }) => attachPG(store.pgs.find((p) => p.id === where.id)),
    count: async ({ where } = {}) => store.pgs.filter((p) => matchesWhere(p, where)).length,
    create: async ({ data }) => {
      const p = { id: uuid(), rating: 0, savedByIds: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      store.pgs.push(p);
      return attachPG(p);
    },
    update: async ({ where, data }) => {
      const p = store.pgs.find((x) => x.id === where.id);
      if (data.savedBy?.connect?.id) p.savedByIds.push(data.savedBy.connect.id);
      if (data.savedBy?.disconnect?.id) p.savedByIds = p.savedByIds.filter((id) => id !== data.savedBy.disconnect.id);
      const { savedBy: _sb, ...rest } = data;
      Object.assign(p, rest, { updatedAt: new Date() });
      return attachPG(p);
    },
    delete: async ({ where }) => {
      const idx = store.pgs.findIndex((p) => p.id === where.id);
      if (idx >= 0) return store.pgs.splice(idx, 1)[0];
      return null;
    },
  };

  prisma.roommateProfile = {
    findMany: async ({ where, skip = 0, take = 50 } = {}) =>
      store.roommates.filter((r) => matchesWhere(r, where)).slice(skip, skip + take).map(attachRoommate),
    findFirst: async ({ where }) => attachRoommate(store.roommates.find((r) => matchesWhere(r, where))),
    findUnique: async ({ where }) =>
      attachRoommate(store.roommates.find((r) => (where.id ? r.id === where.id : r.userId === where.userId))),
    count: async ({ where } = {}) => store.roommates.filter((r) => matchesWhere(r, where)).length,
    create: async ({ data }) => {
      const r = { id: uuid(), moderationStatus: 'APPROVED', createdAt: new Date(), updatedAt: new Date(), ...data };
      store.roommates.push(r);
      return attachRoommate(r);
    },
    update: async ({ where, data }) => {
      const r = store.roommates.find((x) => x.id === where.id);
      Object.assign(r, data, { updatedAt: new Date() });
      return attachRoommate(r);
    },
    delete: async ({ where }) => {
      const idx = store.roommates.findIndex((r) => r.id === where.id);
      if (idx >= 0) return store.roommates.splice(idx, 1)[0];
      return null;
    },
  };

  prisma.trip = {
    findMany: async ({ where, skip = 0, take = 50 } = {}) =>
      store.trips.filter((t) => matchesWhere(t, where)).slice(skip, skip + take).map(attachTrip),
    findUnique: async ({ where }) => attachTrip(store.trips.find((t) => t.id === where.id)),
    count: async ({ where } = {}) => store.trips.filter((t) => matchesWhere(t, where)).length,
    create: async ({ data }) => {
      const { participants, ...rest } = data;
      const t = {
        id: uuid(),
        moderationStatus: 'APPROVED',
        participantIds: participants?.connect?.id ? [participants.connect.id] : [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...rest,
      };
      store.trips.push(t);
      return attachTrip(t);
    },
    update: async ({ where, data }) => {
      const t = store.trips.find((x) => x.id === where.id);
      if (data.participants?.connect?.id && !t.participantIds.includes(data.participants.connect.id)) {
        t.participantIds.push(data.participants.connect.id);
      }
      if (data.participants?.disconnect?.id) {
        t.participantIds = t.participantIds.filter((id) => id !== data.participants.disconnect.id);
      }
      const { participants: _p, ...rest } = data;
      Object.assign(t, rest, { updatedAt: new Date() });
      return attachTrip(t);
    },
    delete: async ({ where }) => {
      const idx = store.trips.findIndex((t) => t.id === where.id);
      if (idx >= 0) return store.trips.splice(idx, 1)[0];
      return null;
    },
  };

  prisma.community = {
    findUnique: async ({ where }) => store.communities.find((c) => c.id === where.id) || null,
  };

  prisma.communityPost = {
    findMany: async ({ where } = {}) => store.communityPosts.filter((p) => matchesWhere(p, where)).map(attachPost),
    findFirst: async ({ where }) => store.communityPosts.find((p) => matchesWhere(p, where)) || null,
    findUnique: async ({ where }) => store.communityPosts.find((p) => p.id === where.id) || null,
    count: async ({ where } = {}) => store.communityPosts.filter((p) => matchesWhere(p, where)).length,
    create: async ({ data }) => {
      const p = { id: uuid(), likesCount: 0, moderationStatus: 'APPROVED', createdAt: new Date(), updatedAt: new Date(), ...data };
      store.communityPosts.push(p);
      return attachPost(p);
    },
    update: async ({ where, data }) => {
      const p = store.communityPosts.find((x) => x.id === where.id);
      Object.assign(p, data, { updatedAt: new Date() });
      return attachPost(p);
    },
    delete: async ({ where }) => {
      const idx = store.communityPosts.findIndex((p) => p.id === where.id);
      if (idx >= 0) return store.communityPosts.splice(idx, 1)[0];
      return null;
    },
  };

  prisma.chat = {
    findFirst: async ({ where }) => attachChat(store.chats.find((c) => matchesWhere(c, where))),
    findUnique: async ({ where }) => attachChat(store.chats.find((c) => c.id === where.id)),
    create: async ({ data }) => {
      const { participants, ...rest } = data;
      const c = {
        id: uuid(),
        participantIds: (participants?.connect || []).map((x) => x.id),
        lastMessage: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...rest,
      };
      store.chats.push(c);
      return attachChat(c);
    },
    update: async ({ where, data }) => {
      const c = store.chats.find((x) => x.id === where.id);
      Object.assign(c, data, { updatedAt: new Date() });
      return attachChat(c);
    },
  };

  prisma.message = {
    create: async ({ data }) => {
      const m = { id: uuid(), createdAt: new Date(), ...data };
      store.messages.push(m);
      return { ...m, sender: enrichUser(m.senderId) };
    },
  };

  prisma.report = {
    findMany: async ({ where } = {}) =>
      store.reports.filter((r) => matchesWhere(r, where)).map((r) => ({ ...r, reporter: enrichUser(r.reporterId) })),
    findUnique: async ({ where }) => store.reports.find((r) => r.id === where.id) || null,
    count: async ({ where } = {}) => store.reports.filter((r) => matchesWhere(r, where)).length,
    create: async ({ data }) => {
      const r = { id: uuid(), createdAt: new Date(), updatedAt: new Date(), ...data };
      store.reports.push(r);
      return r;
    },
    update: async ({ where, data }) => {
      const r = store.reports.find((x) => x.id === where.id);
      Object.assign(r, data, { updatedAt: new Date() });
      return r;
    },
  };

  prisma.notification = {
    findMany: async ({ where } = {}) => store.notifications.filter((n) => matchesWhere(n, where)),
    findUnique: async ({ where }) => store.notifications.find((n) => n.id === where.id) || null,
    count: async ({ where } = {}) => store.notifications.filter((n) => matchesWhere(n, where)).length,
    create: async ({ data }) => {
      const n = { id: uuid(), isRead: false, createdAt: new Date(), ...data };
      store.notifications.push(n);
      return n;
    },
    update: async ({ where, data }) => {
      const n = store.notifications.find((x) => x.id === where.id);
      Object.assign(n, data);
      return n;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const n of store.notifications) {
        if (matchesWhere(n, where)) {
          Object.assign(n, data);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.chatSafetyEvent = {
    findMany: async () =>
      store.chatSafetyEvents.map((e) => ({ ...e, user: enrichUser(e.userId) })),
    count: async () => store.chatSafetyEvents.length,
    create: async ({ data }) => {
      const e = { id: uuid(), createdAt: new Date(), ...data };
      store.chatSafetyEvents.push(e);
      return e;
    },
  };

  prisma.city = {
    findMany: async () => store.cities.map((c) => ({ ...c, _count: { localities: c.localities.length, colleges: c.colleges.length } })),
    findUnique: async ({ where }) => store.cities.find((c) => c.slug === where.slug) || null,
  };

  prisma.place = {
    findMany: async ({ where } = {}) => store.places.filter((p) => matchesWhere(p, where)),
  };
}

// ---------------------------------------------------------------------------
// Seed Test Entities
// ---------------------------------------------------------------------------
function makeUser(overrides) {
  const u = {
    id: uuid(),
    name: 'Test User',
    email: `${uuid()}@example.com`,
    role: 'STUDENT',
    isVerified: false,
    trustScore: 70,
    streakCount: 0,
    avatar: null,
    city: 'Bengaluru',
    college: 'IISc',
    bio: 'Hello JhoomRahi!',
    interests: ['Coding', 'Travel'],
    onboardingCompleted: true,
    isPrivate: false,
    showCity: true,
    showSaved: true,
    allowConnectionRequests: true,
    warningCount: 0,
    isBanned: false,
    banReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  store.users.push(u);
  const sess = { id: uuid(), userId: u.id, lastActiveAt: new Date() };
  store.sessions.push(sess);
  const token = generateAccessToken({ id: u.id, role: u.role }, sess.id);
  return { user: u, cookie: `accessToken=${token}` };
}

installMockPrisma();
const app = require('../src/app');

let server;
let baseUrl;
let alice, bob, carol, admin;
let commId;

async function req(method, path, { cookie, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

test.before(async () => {
  alice = makeUser({ name: 'Alice Sharma', city: 'Bengaluru', isVerified: true });
  bob = makeUser({ name: 'Bob Verma', city: 'Pune' });
  carol = makeUser({ name: 'Carol Nair', city: 'New Delhi' });
  admin = makeUser({ name: 'Site Admin', role: 'ADMIN', isVerified: true });

  commId = uuid();
  store.communities.push({ id: commId, name: 'Bengaluru Devs', city: 'Bengaluru', category: 'Tech' });

  store.cities.push({
    id: uuid(),
    slug: 'bengaluru',
    name: 'Bengaluru',
    state: 'Karnataka',
    latitude: 12.9716,
    longitude: 77.5946,
    dataSource: 'curated_public_reference',
    isDemoData: false,
    localities: [{ name: 'HSR Layout', latitude: 12.9121, longitude: 77.6446 }],
    colleges: [{ name: 'IISc', shortName: 'IISc', type: 'University', latitude: 13.0219, longitude: 77.5671 }],
  });

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/v1`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('health check returns ok', async () => {
  const res = await req('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('auth guard protects private endpoints', async () => {
  const res = await req('GET', '/notifications');
  assert.equal(res.status, 401);
});

test('discover cities & live-places honest fallback work', async () => {
  const cities = await req('GET', '/discover/cities');
  assert.equal(cities.status, 200);
  assert.equal(cities.body.data.cities.length, 1);
  assert.equal(cities.body.data.cities[0].dataSource, 'curated_public_reference');

  const detail = await req('GET', '/discover/cities/bengaluru');
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.city.name, 'Bengaluru');

  const live = await req('GET', '/discover/live-places?q=cafe');
  assert.equal(live.status, 200);
  assert.equal(live.body.data.liveAvailable, false);
  assert.equal(live.body.data.isDemoData, true);
});

test('connection lifecycle: send, self/duplicate guard, accept, list, notifications', async () => {
  // Self connect rejected
  const selfRes = await req('POST', '/connections', { cookie: alice.cookie, body: { receiverId: alice.user.id } });
  assert.equal(selfRes.status, 400);

  // Alice sends to Bob
  const sendRes = await req('POST', '/connections', { cookie: alice.cookie, body: { receiverId: bob.user.id } });
  assert.equal(sendRes.status, 201);
  const connId = sendRes.body.data.connection.id;

  // Duplicate rejected
  const dupRes = await req('POST', '/connections', { cookie: alice.cookie, body: { receiverId: bob.user.id } });
  assert.equal(dupRes.status, 409);

  // Sender cannot accept own sent request
  const selfAccept = await req('PATCH', `/connections/${connId}`, { cookie: alice.cookie, body: { status: 'ACCEPTED' } });
  assert.equal(selfAccept.status, 403);

  // Bob accepts
  const acceptRes = await req('PATCH', `/connections/${connId}`, { cookie: bob.cookie, body: { status: 'ACCEPTED' } });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.body.data.connection.status, 'ACCEPTED');

  // Bob received CONNECTION_REQUEST notification, Alice received CONNECTION_ACCEPTED
  const bobNotifs = await req('GET', '/notifications', { cookie: bob.cookie });
  assert.ok(bobNotifs.body.data.notifications.some((n) => n.type === 'CONNECTION_REQUEST'));
  const aliceNotifs = await req('GET', '/notifications', { cookie: alice.cookie });
  assert.ok(aliceNotifs.body.data.notifications.some((n) => n.type === 'CONNECTION_ACCEPTED'));

  // Mark all read works
  const readAll = await req('PATCH', '/notifications/read-all', { cookie: alice.cookie });
  assert.equal(readAll.status, 200);

  // Profile view shows connected state AND connections list entries with viewer state
  const bobProfile = await req('GET', `/users/${bob.user.id}`, { cookie: alice.cookie });
  assert.equal(bobProfile.status, 200);
  assert.equal(bobProfile.body.data.connection.state, 'connected');
  assert.equal(bobProfile.body.data.connections.length, 1);
});

test('privacy controls hide private profile details from non-connections', async () => {
  await req('PUT', '/users/me', {
    cookie: carol.cookie,
    body: { isPrivate: true, showCity: false, allowConnectionRequests: false },
  });

  const viewByBob = await req('GET', `/users/${carol.user.id}`, { cookie: bob.cookie });
  assert.equal(viewByBob.status, 200);
  assert.equal(viewByBob.body.data.canSeeFullProfile, false);
  assert.equal(viewByBob.body.data.user.city, null);

  // Requests disabled returns 403
  const connRes = await req('POST', '/connections', { cookie: bob.cookie, body: { receiverId: carol.user.id } });
  assert.equal(connRes.status, 403);
});

test('PG CRUD, moderation gating, admin approval, verified badge & distance sort', async () => {
  const createRes = await req('POST', '/pgs', {
    cookie: alice.cookie,
    body: {
      title: 'Sunny HSR Layout Studio PG',
      type: 'Student PG',
      gender: 'UNISEX',
      city: 'Bengaluru',
      area: 'HSR Layout',
      rent: 13000,
      deposit: 13000,
      amenities: ['Wi-Fi', '24h Geyser'],
      latitude: 12.9121,
      longitude: 77.6446,
    },
  });
  assert.equal(createRes.status, 201);
  const pgId = createRes.body.data.pg.id;
  assert.equal(createRes.body.data.pg.moderationStatus, 'PENDING');

  // Hidden from public before approval
  const pubBefore = await req('GET', '/pgs?city=Bengaluru');
  assert.equal(pubBefore.body.data.pgs.some((p) => p.id === pgId), false);

  // Visible to owner in /pgs/mine
  const mine = await req('GET', '/pgs/mine', { cookie: alice.cookie });
  assert.equal(mine.body.data.pgs.some((p) => p.id === pgId), true);

  // Non-admin blocked from admin routes
  const forbiddenAdmin = await req('GET', '/admin/stats', { cookie: alice.cookie });
  assert.equal(forbiddenAdmin.status, 403);

  // Admin approves & verifies
  const modRes = await req('PATCH', `/admin/pgs/${pgId}/moderate`, {
    cookie: admin.cookie,
    body: { moderationStatus: 'APPROVED', isVerified: true },
  });
  assert.equal(modRes.status, 200);
  assert.equal(modRes.body.data.pg.isVerified, true);

  // Public list now returns PG with computed distanceKm
  const pubAfter = await req('GET', '/pgs?city=Bengaluru&lat=12.9344&lng=77.6062&sortBy=distance');
  assert.equal(pubAfter.status, 200);
  const found = pubAfter.body.data.pgs.find((p) => p.id === pgId);
  assert.ok(found);
  assert.ok(found.distanceKm > 0 && found.distanceKm < 10);

  // BOLA: Bob cannot delete Alice's PG
  const bolaDel = await req('DELETE', `/pgs/${pgId}`, { cookie: bob.cookie });
  assert.equal(bolaDel.status, 403);

  // Owner can edit
  const editRes = await req('PUT', `/pgs/${pgId}`, { cookie: alice.cookie, body: { rent: 12500 } });
  assert.equal(editRes.status, 200);
  assert.equal(editRes.body.data.pg.rent, 12500);
});

test('roommate & community post CRUD + ownership checks', async () => {
  const rmCreate = await req('POST', '/roommates', {
    cookie: alice.cookie,
    body: { sleepHabit: 'night_owl', foodHabit: 'pure_veg', cleanliness: 'daily_tidy', budget: 12000, city: 'Bengaluru', targetAreas: ['HSR'] },
  });
  assert.equal(rmCreate.status, 201);
  const rmId = rmCreate.body.data.roommate.id;

  const rmUpdate = await req('PUT', `/roommates/${rmId}`, { cookie: alice.cookie, body: { budget: 11500 } });
  assert.equal(rmUpdate.status, 200);

  const postCreate = await req('POST', `/communities/${commId}/posts`, {
    cookie: alice.cookie,
    body: { content: 'Looking for chai buddies in HSR!', tags: ['HSR'] },
  });
  assert.equal(postCreate.status, 201);
  const postId = postCreate.body.data.post.id;

  // Bob cannot edit Alice's post
  const bolaEdit = await req('PUT', `/communities/${commId}/posts/${postId}`, {
    cookie: bob.cookie,
    body: { content: 'Hacked' },
  });
  assert.equal(bolaEdit.status, 403);

  // Alice edits and deletes her post
  const editPost = await req('PUT', `/communities/${commId}/posts/${postId}`, {
    cookie: alice.cookie,
    body: { content: 'Updated chai meetup at 7 PM!' },
  });
  assert.equal(editPost.status, 200);

  const delPost = await req('DELETE', `/communities/${commId}/posts/${postId}`, { cookie: alice.cookie });
  assert.equal(delPost.status, 200);
});

test('chat safety blocks phone, email, UPI & links and enforces warn/ban policy', async () => {
  const offender = makeUser({ name: 'Spammer Dev' });
  const chatRes = await req('POST', '/chats', {
    cookie: offender.cookie,
    body: { participantId: alice.user.id },
  });
  assert.equal(chatRes.status, 201);
  const chatId = chatRes.body.data.chat.id;

  // Safe message succeeds
  const safe = await req('POST', `/chats/${chatId}/messages`, {
    cookie: offender.cookie,
    body: { text: 'Hi! Is the rent ₹12,500 inclusive of Wi-Fi?', type: 'TEXT' },
  });
  assert.equal(safe.status, 201);

  // Strikes 1, 2, 3 (Phone, Email, UPI) => 400 Warning
  for (const text of ['Call 9876543210', 'Mail scam@gmail.com', 'Pay advance@ybl']) {
    const blocked = await req('POST', `/chats/${chatId}/messages`, {
      cookie: offender.cookie,
      body: { text, type: 'TEXT' },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.body.code, 'CHAT_SAFETY_VIOLATION');
  }

  // Strike 4 (External link) => 403 Auto-ban
  const banned = await req('POST', `/chats/${chatId}/messages`, {
    cookie: offender.cookie,
    body: { text: 'Join https://wa.me/919876543210', type: 'TEXT' },
  });
  assert.equal(banned.status, 403);
  assert.equal(banned.body.code, 'ACCOUNT_BANNED');

  // Banned user can no longer access protected endpoints
  const afterBan = await req('GET', '/notifications', { cookie: offender.cookie });
  assert.equal(afterBan.status, 403);

  // Admin sees logged safety events
  const queue = await req('GET', '/admin/moderation', { cookie: admin.cookie });
  assert.equal(queue.status, 200);
  assert.equal(queue.body.data.safetyEvents.length, 4);
});

test('block user removes connection and blocks future connects & chats; report works', async () => {
  const reportRes = await req('POST', '/reports', {
    cookie: alice.cookie,
    body: { targetType: 'USER', targetId: bob.user.id, reason: 'Spam behavior' },
  });
  assert.equal(reportRes.status, 201);

  const selfRep = await req('POST', '/reports', {
    cookie: alice.cookie,
    body: { targetType: 'USER', targetId: alice.user.id, reason: 'Self' },
  });
  assert.equal(selfRep.status, 400);

  const blkRes = await req('POST', `/users/${bob.user.id}/block`, { cookie: alice.cookie, body: { reason: 'Unwanted contact' } });
  assert.equal(blkRes.status, 201);

  // Search excludes blocked user
  const search = await req('GET', '/users/search?q=Bob', { cookie: alice.cookie });
  assert.equal(search.body.data.users.length, 0);

  // Blocked user cannot send connection request
  const connAfterBlock = await req('POST', '/connections', { cookie: bob.cookie, body: { receiverId: alice.user.id } });
  assert.equal(connAfterBlock.status, 403);

  // Unblock restores ability
  const unblk = await req('DELETE', `/users/${bob.user.id}/block`, { cookie: alice.cookie });
  assert.equal(unblk.status, 200);
});

test('regression: demo slug PG ID returns 200, invalid/malicious IDs return 400', async () => {
  const demoPgId = 'demo-pg-hyd-gb-04';
  store.pgs.push({
    id: demoPgId,
    title: '[Demo] Lakeview Tech Co-Living Loft',
    type: 'PG / Co-Living',
    gender: 'MALE',
    city: 'Hyderabad',
    area: 'Gachibowli',
    rent: 11200,
    deposit: 11200,
    amenities: ['Wi-Fi', 'Gym'],
    images: ['https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?w=800'],
    isVerified: false,
    isDemoData: true,
    dataSource: 'curated_seed',
    moderationStatus: 'APPROVED',
    ownerId: admin.user.id,
    savedByIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  // Slug ID must work (200) AND owner must NOT leak ADMIN role
    const demoRes = await req('GET', `/pgs/${demoPgId}`);
    assert.equal(demoRes.status, 200);
    assert.equal(demoRes.body.data.pg.id, demoPgId);
    assert.equal(demoRes.body.data.pg.isDemoData, true);
    assert.equal(demoRes.body.data.pg.owner.role, undefined);
    assert.equal(JSON.stringify(demoRes.body).includes('"ADMIN"'), false);

  // Admin can moderate slug ID (200), non-admin gets 403
  const stuMod = await req('PATCH', `/admin/pgs/${demoPgId}/moderate`, {
    cookie: alice.cookie,
    body: { isVerified: true },
  });
  assert.equal(stuMod.status, 403);

  const admMod = await req('PATCH', `/admin/pgs/${demoPgId}/moderate`, {
    cookie: admin.cookie,
    body: { isVerified: false },
  });
  assert.equal(admMod.status, 200);

  // Invalid / malicious IDs must return 400
  for (const badId of ['a', 'bad id space', "pg'OR'1'='1", 'pg$bad!']) {
    const badRes = await req('GET', `/pgs/${encodeURIComponent(badId)}`);
    assert.equal(badRes.status, 400, `Expected 400 for invalid PG ID: ${badId}`);
  }
});

test('security: public user profile & search never expose ADMIN role', async () => {
  const pubAdmin = await req('GET', `/users/${admin.user.id}`, { cookie: alice.cookie });
  assert.equal(pubAdmin.status, 200);
  assert.notEqual(pubAdmin.body.data.user.role, 'ADMIN');
  assert.equal(pubAdmin.body.data.user.role, 'MEMBER');
  assert.equal(JSON.stringify(pubAdmin.body).includes('"ADMIN"'), false);

  const searchAdmin = await req('GET', '/users/search?q=Site', { cookie: alice.cookie });
  assert.equal(searchAdmin.status, 200);
  assert.equal(searchAdmin.body.data.users.length, 1);
  assert.equal(searchAdmin.body.data.users[0].role, 'MEMBER');
  assert.equal(JSON.stringify(searchAdmin.body).includes('"ADMIN"'), false);
});
