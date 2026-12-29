/**
 * Phase 4B Social & UX Flows Verification Tests
 * - Connections counts, pagination caps, privacy gating, block filtering, ADMIN masking
 * - Notifications enrichment (live connectionStatus + safe sender), auto mark-read on accept/decline, community join notif
 * - ProfileVisit recording, self-view ignore, daily dedupe, block gating, isPrivate hiding, pagination, ADMIN masking
 * - Frontend wiring checks: chat->profile, roommate/PG/trip/community/connections/notifications links, zero public ADMIN leak
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_phase4b_social_suite_1234567890';

const prisma = require('../src/config/db');
const { generateAccessToken } = require('../src/utils/jwt');

const uuid = () => crypto.randomUUID();
const ROOT = path.resolve(__dirname, '..', '..');

// In-memory store scoped to Phase 4B tests
const store = {
  users: [],
  sessions: [],
  connections: [],
  userBlocks: [],
  notifications: [],
  communities: [],
  profileVisits: [],
};

const pickSelect = (obj, select) => {
  if (!obj) return null;
  if (!select) return { ...obj };
  const out = {};
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = obj[k];
    else if (v && typeof v === 'object' && k === '_count') out[k] = obj._count;
  }
  return out;
};

const matchField = (val, cond) => {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== 'object') return val === cond;
  if (cond.path && Array.isArray(cond.path)) {
    let cur = val;
    for (const p of cond.path) cur = cur?.[p];
    return cur === cond.equals;
  }
  if (cond.in) return cond.in.includes(val);
  if (cond.notIn) return !cond.notIn.includes(val);
  if (cond.not !== undefined) return val !== cond.not;
  if (cond.equals !== undefined) return val === cond.equals;
  return true;
};

const matchesWhere = (row, where = {}) => {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') {
      if (!v.some((c) => matchesWhere(row, c))) return false;
    } else if (k === 'AND') {
      if (!v.every((c) => matchesWhere(row, c))) return false;
    } else if (k === 'viewer' && v && typeof v === 'object') {
      const u = store.users.find((x) => x.id === row.viewerId);
      if (!u || !matchesWhere(u, v)) return false;
    } else if (!matchField(row[k], v)) {
      return false;
    }
  }
  return true;
};

const attachConnectionInclude = (c, include) => {
  if (!include) return { ...c };
  const out = { ...c };
  if (include.sender) {
    const u = store.users.find((x) => x.id === c.senderId);
    out.sender = pickSelect(u, include.sender.select);
  }
  if (include.receiver) {
    const u = store.users.find((x) => x.id === c.receiverId);
    out.receiver = pickSelect(u, include.receiver.select);
  }
  return out;
};

// Save original prisma methods and install mocks cleanly for this test file
const original = {
  $transaction: prisma.$transaction,
  user: { ...prisma.user },
  session: { ...prisma.session },
  connection: { ...prisma.connection },
  userBlock: { ...prisma.userBlock },
  notification: { ...prisma.notification },
  community: { ...prisma.community },
  profileVisit: prisma.profileVisit ? { ...prisma.profileVisit } : undefined,
};

let server;
let baseUrl;

const makeUser = (overrides = {}) => {
  const id = overrides.id || uuid();
  const user = {
    id,
    name: overrides.name || 'User',
    email: overrides.email || `${id.slice(0, 8)}@example.com`,
    password: 'hashed_password',
    role: overrides.role || 'STUDENT',
    isVerified: overrides.isVerified ?? true,
    trustScore: overrides.trustScore ?? 75,
    streakCount: 0,
    avatar: overrides.avatar || null,
    city: overrides.city || 'Bengaluru',
    college: overrides.college || 'IISc',
    bio: overrides.bio || 'Hello JhoomRahi!',
    interests: [],
    onboardingCompleted: true,
    isPrivate: overrides.isPrivate ?? false,
    showCity: overrides.showCity ?? true,
    showSaved: true,
    allowConnectionRequests: overrides.allowConnectionRequests ?? true,
    warningCount: 0,
    isBanned: overrides.isBanned ?? false,
    banReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  store.users.push(user);
  const sessId = uuid();
  store.sessions.push({ id: sessId, userId: user.id, lastActiveAt: new Date() });
  const token = generateAccessToken({ id: user.id, role: user.role }, sessId);
  return { user, token };
};

const api = async (method, urlPath, { token, body } = {}) => {
  const headers = { 'X-Requested-With': 'JhoomRahi' };
  if (token) headers.Cookie = `accessToken=${token}`;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: payload });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
};

test.before(async () => {
  prisma.$transaction = async (arg) => {
    if (typeof arg === 'function') return arg(prisma);
    return Promise.all(arg);
  };

  prisma.session.findUnique = async ({ where }) => {
    const sess = store.sessions.find((s) => s.id === where.id);
    if (!sess) return null;
    const u = store.users.find((x) => x.id === sess.userId);
    return u ? { ...sess, user: { ...u } } : null;
  };
  prisma.session.update = async ({ where, data }) => {
    const s = store.sessions.find((x) => x.id === where.id);
    if (s) Object.assign(s, data);
    return s || null;
  };

  prisma.user.findUnique = async ({ where, select }) => {
    const u = store.users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
    return u ? pickSelect(u, select) : null;
  };
  prisma.user.findMany = async ({ where, select }) =>
    store.users.filter((u) => matchesWhere(u, where)).map((u) => pickSelect(u, select));

  prisma.userBlock.findFirst = async ({ where, select }) => {
    const b = store.userBlocks.find((x) => matchesWhere(x, where));
    return b ? pickSelect(b, select) : null;
  };
  prisma.userBlock.findMany = async ({ where, select }) =>
    store.userBlocks.filter((x) => matchesWhere(x, where)).map((x) => pickSelect(x, select));
  prisma.userBlock.findUnique = async ({ where, select }) => {
    const key = where.blockerId_blockedId;
    const b = store.userBlocks.find((x) => x.blockerId === key.blockerId && x.blockedId === key.blockedId);
    return b ? pickSelect(b, select) : null;
  };
  prisma.userBlock.create = async ({ data }) => {
    const b = { id: uuid(), ...data, createdAt: new Date() };
    store.userBlocks.push(b);
    return b;
  };

  prisma.connection.findMany = async ({ where, skip = 0, take = 50, include, select }) => {
    const rows = store.connections
      .filter((c) => matchesWhere(c, where))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(skip, skip + take);
    if (select) return rows.map((r) => pickSelect(r, select));
    return rows.map((r) => attachConnectionInclude(r, include));
  };
  prisma.connection.findFirst = async ({ where, select }) => {
    const c = store.connections.find((x) => matchesWhere(x, where));
    return c ? pickSelect(c, select) : null;
  };
  prisma.connection.findUnique = async ({ where, select }) => {
    const c = store.connections.find((x) => x.id === where.id);
    return c ? pickSelect(c, select) : null;
  };
  prisma.connection.count = async ({ where }) =>
    store.connections.filter((c) => matchesWhere(c, where)).length;
  prisma.connection.create = async ({ data, include }) => {
    const c = { id: uuid(), ...data, createdAt: new Date(), updatedAt: new Date() };
    store.connections.push(c);
    return attachConnectionInclude(c, include);
  };
  prisma.connection.update = async ({ where, data, include }) => {
    const c = store.connections.find((x) => x.id === where.id);
    if (!c) return null;
    Object.assign(c, data, { updatedAt: new Date() });
    return attachConnectionInclude(c, include);
  };
  prisma.connection.delete = async ({ where }) => {
    const idx = store.connections.findIndex((x) => x.id === where.id);
    if (idx >= 0) return store.connections.splice(idx, 1)[0];
    return null;
  };
  prisma.connection.deleteMany = async ({ where }) => {
    const before = store.connections.length;
    store.connections = store.connections.filter((c) => !matchesWhere(c, where));
    return { count: before - store.connections.length };
  };

  prisma.notification.findMany = async ({ where, skip = 0, take = 50 }) =>
    store.notifications
      .filter((n) => matchesWhere(n, where))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(skip, skip + take);
  prisma.notification.count = async ({ where }) =>
    store.notifications.filter((n) => matchesWhere(n, where)).length;
  prisma.notification.findUnique = async ({ where, select }) => {
    const n = store.notifications.find((x) => x.id === where.id);
    return n ? pickSelect(n, select) : null;
  };
  prisma.notification.create = async ({ data }) => {
    const n = { id: uuid(), isRead: false, ...data, createdAt: new Date() };
    store.notifications.push(n);
    return n;
  };
  prisma.notification.update = async ({ where, data }) => {
    const n = store.notifications.find((x) => x.id === where.id);
    if (!n) return null;
    Object.assign(n, data);
    return n;
  };
  prisma.notification.updateMany = async ({ where, data }) => {
    let count = 0;
    for (const n of store.notifications) {
      if (matchesWhere(n, where)) {
        Object.assign(n, data);
        count += 1;
      }
    }
    return { count };
  };

  prisma.community.findUnique = async ({ where, select }) => {
    const c = store.communities.find((x) => x.id === where.id);
    if (!c) return null;
    const filterMemberId = select?.members?.where?.id;
    const filteredMembers = filterMemberId
      ? c.memberIds.filter((id) => id === filterMemberId).map((id) => ({ id }))
      : c.memberIds.map((id) => ({ id }));
    return { ...c, members: filteredMembers };
  };
  prisma.community.update = async ({ where, data, include }) => {
    const c = store.communities.find((x) => x.id === where.id);
    if (!c) return null;
    if (data.members?.connect?.id && !c.memberIds.includes(data.members.connect.id)) {
      c.memberIds.push(data.members.connect.id);
    }
    if (typeof data.membersCount === 'number') {
      c.membersCount = data.membersCount;
    }
    const out = { ...c };
    if (include?._count) out._count = { members: c.memberIds.length };
    if (include?.creator) out.creator = pickSelect(store.users.find((u) => u.id === c.creatorId), include.creator.select);
    if (include?.members) out.members = c.memberIds.map((id) => ({ id }));
    if (include?.posts) out.posts = [];
    return out;
  };

  if (!prisma.profileVisit) prisma.profileVisit = {};
  prisma.profileVisit.findUnique = async ({ where, select }) => {
    const key = where.viewerId_viewedUserId_visitDay;
    const v = store.profileVisits.find(
      (x) =>
        x.viewerId === key.viewerId &&
        x.viewedUserId === key.viewedUserId &&
        x.visitDay === key.visitDay
    );
    return v ? pickSelect(v, select) : null;
  };
  prisma.profileVisit.upsert = async ({ where, create, update }) => {
    const key = where.viewerId_viewedUserId_visitDay;
    let v = store.profileVisits.find(
      (x) =>
        x.viewerId === key.viewerId &&
        x.viewedUserId === key.viewedUserId &&
        x.visitDay === key.visitDay
    );
    if (v) {
      Object.assign(v, update, { updatedAt: new Date() });
      return v;
    }
    v = { id: uuid(), ...create, visitedAt: new Date(), updatedAt: new Date() };
    store.profileVisits.push(v);
    return v;
  };
  prisma.profileVisit.findMany = async ({ where, skip = 0, take = 50, distinct, include, select }) => {
    let rows = store.profileVisits
      .filter((v) => matchesWhere(v, where))
      .sort((a, b) => b.visitedAt - a.visitedAt);
    if (Array.isArray(distinct) && distinct.includes('viewerId')) {
      const seen = new Set();
      rows = rows.filter((r) => {
        if (seen.has(r.viewerId)) return false;
        seen.add(r.viewerId);
        return true;
      });
    }
    rows = rows.slice(skip, skip + take);
    if (select) return rows.map((r) => pickSelect(r, select));
    return rows.map((r) => {
      const out = { ...r };
      if (include?.viewer) {
        const u = store.users.find((x) => x.id === r.viewerId);
        out.viewer = pickSelect(u, include.viewer.select);
      }
      return out;
    });
  };
  prisma.profileVisit.count = async ({ where }) =>
    store.profileVisits.filter((v) => matchesWhere(v, where)).length;

  const app = require('../src/app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  prisma.$transaction = original.$transaction;
  Object.assign(prisma.user, original.user);
  Object.assign(prisma.session, original.session);
  Object.assign(prisma.connection, original.connection);
  Object.assign(prisma.userBlock, original.userBlock);
  Object.assign(prisma.notification, original.notification);
  Object.assign(prisma.community, original.community);
  if (original.profileVisit) prisma.profileVisit = original.profileVisit;
});

test('connections: counts, pagination cap, privacy, block filtering & no ADMIN leak', async () => {
  store.users.length = 0;
  store.sessions.length = 0;
  store.connections.length = 0;
  store.userBlocks.length = 0;
  store.notifications.length = 0;

  const alice = makeUser({ name: 'Alice', role: 'STUDENT' });
  const bob = makeUser({ name: 'Bob Admin', role: 'ADMIN', showCity: false, isPrivate: true, city: 'SecretCity', college: 'SecretCol' });
  const carol = makeUser({ name: 'Carol', role: 'PROFESSIONAL' });
  const dave = makeUser({ name: 'Dave Blocked', role: 'OWNER' });

  // Alice sends to Bob (will remain PENDING outgoing for Alice, incoming for Bob)
  const send1 = await api('POST', '/api/v1/connections', { token: alice.token, body: { receiverId: bob.user.id } });
  assert.equal(send1.status, 201);

  // Carol sends to Alice (incoming PENDING)
  const send2 = await api('POST', '/api/v1/connections', { token: carol.token, body: { receiverId: alice.user.id } });
  assert.equal(send2.status, 201);

  // Dave connects to Alice, then gets blocked
  const send3 = await api('POST', '/api/v1/connections', { token: dave.user.id ? dave.token : '', body: { receiverId: alice.user.id } });
  assert.equal(send3.status, 201);
  const blockRes = await api('POST', `/api/v1/users/${dave.user.id}/block`, { token: alice.token, body: { reason: 'spam' } });
  assert.equal(blockRes.status, 201);

  // Alice fetches connections — counts must exclude blocked Dave
  const listRes = await api('GET', '/api/v1/connections?page=1&limit=10', { token: alice.token });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.data.counts.accepted, 0);
  assert.equal(listRes.body.data.counts.pendingReceived, 1);
  assert.equal(listRes.body.data.counts.pendingSent, 1);
  assert.equal(listRes.body.data.counts.total, 2);

  // Bob's role must be masked to MEMBER; showCity=false hides city; isPrivate hides college before accept
  const bobEntry = listRes.body.data.connections.find((c) => c.otherUser?.id === bob.user.id);
  assert.ok(bobEntry);
  assert.equal(bobEntry.otherUser.role, 'MEMBER');
  assert.notEqual(bobEntry.otherUser.role, 'ADMIN');
  assert.equal(bobEntry.otherUser.city, null);
  assert.equal(bobEntry.otherUser.college, null);

  // Limit > 100 must be rejected or capped safely by validator/pagination
  const capRes = await api('GET', '/api/v1/connections?page=1&limit=999', { token: alice.token });
  assert.equal(capRes.status, 400);

  // Accept Carol's request and verify notification auto-read + acceptance notification created
  const acceptRes = await api('PATCH', `/api/v1/connections/${send2.body.data.connection.id}`, {
    token: alice.token,
    body: { status: 'ACCEPTED' },
  });
  assert.equal(acceptRes.status, 200);

  const afterCounts = await api('GET', '/api/v1/connections', { token: alice.token });
  assert.equal(afterCounts.body.data.counts.accepted, 1);
  assert.equal(afterCounts.body.data.counts.pendingReceived, 0);

  const carolNotifs = await api('GET', '/api/v1/notifications', { token: carol.token });
  assert.ok(carolNotifs.body.data.notifications.some((n) => n.type === 'CONNECTION_ACCEPTED'));
});

test('notifications: CONNECTION_REQUEST enrichment, inline status sync & community join notif', async () => {
  store.users.length = 0;
  store.sessions.length = 0;
  store.connections.length = 0;
  store.notifications.length = 0;
  store.communities.length = 0;

  const creator = makeUser({ name: 'Tribe Admin', role: 'ADMIN' });
  const joiner = makeUser({ name: 'Maya', role: 'STUDENT' });

  const comm = {
    id: uuid(),
    name: 'Bengaluru Devs',
    category: 'City Chapter',
    city: 'Bengaluru',
    creatorId: creator.user.id,
    memberIds: [creator.user.id],
    membersCount: 1,
    createdAt: new Date(),
  };
  store.communities.push(comm);

  // Join community notifies creator
  const joinRes = await api('POST', `/api/v1/communities/${comm.id}/join`, { token: joiner.token });
  assert.equal(joinRes.status, 200);

  // Maya sends connection request to Tribe Admin
  const reqRes = await api('POST', '/api/v1/connections', { token: joiner.token, body: { receiverId: creator.user.id } });
  assert.equal(reqRes.status, 201);
  const connId = reqRes.body.data.connection.id;

  const creatorNotifs = await api('GET', '/api/v1/notifications', { token: creator.token });
  assert.equal(creatorNotifs.status, 200);
  const connNotif = creatorNotifs.body.data.notifications.find((n) => n.type === 'CONNECTION_REQUEST');
  assert.ok(connNotif);
  assert.equal(connNotif.connectionId, connId);
  assert.equal(connNotif.connectionStatus, 'PENDING');
  assert.equal(connNotif.sender.id, joiner.user.id);
  assert.equal('role' in connNotif.sender, false);
  assert.equal('email' in connNotif.sender, false);
  assert.ok(creatorNotifs.body.data.notifications.some((n) => n.title === 'New community member'));

  // Accept via connections PATCH -> notification auto-marked read & status becomes ACCEPTED
  const accRes = await api('PATCH', `/api/v1/connections/${connId}`, {
    token: creator.token,
    body: { status: 'ACCEPTED' },
  });
  assert.equal(accRes.status, 200);

  const refreshed = await api('GET', '/api/v1/notifications', { token: creator.token });
  const updatedConnNotif = refreshed.body.data.notifications.find((n) => n.id === connNotif.id);
  assert.equal(updatedConnNotif.connectionStatus, 'ACCEPTED');
  assert.equal(updatedConnNotif.isRead, true);

  // Mark all read
  const readAllRes = await api('PATCH', '/api/v1/notifications/read-all', { token: creator.token });
  assert.equal(readAllRes.status, 200);
  const afterAll = await api('GET', '/api/v1/notifications', { token: creator.token });
  assert.equal(afterAll.body.data.unreadCount, 0);
});

test('profile visits: record, self-ignore, daily dedupe, block gating, isPrivate hiding & no ADMIN leak', async () => {
  store.users.length = 0;
  store.sessions.length = 0;
  store.userBlocks.length = 0;
  store.profileVisits.length = 0;

  const owner = makeUser({ name: 'Riya', role: 'STUDENT' });
  const publicAdmin = makeUser({ name: 'Mod User', role: 'ADMIN', isPrivate: false });
  const privateViewer = makeUser({ name: 'Shy User', role: 'STUDENT', isPrivate: true });
  const blockedViewer = makeUser({ name: 'Blocked User', role: 'OWNER' });

  // Block user
  await api('POST', `/api/v1/users/${blockedViewer.user.id}/block`, { token: owner.token, body: {} });

  // Self-visit ignored
  const selfRes = await api('POST', `/api/v1/users/${owner.user.id}/visit`, { token: owner.token });
  assert.equal(selfRes.status, 200);
  assert.equal(selfRes.body.data.recorded, false);
  assert.equal(selfRes.body.data.reason, 'self_view');

  // Blocked visitor ignored
  const blockedRes = await api('POST', `/api/v1/users/${owner.user.id}/visit`, { token: blockedViewer.token });
  assert.equal(blockedRes.status, 200);
  assert.equal(blockedRes.body.data.recorded, false);
  assert.equal(blockedRes.body.data.reason, 'blocked');

  // First visit by publicAdmin records
  const v1 = await api('POST', `/api/v1/users/${owner.user.id}/visit`, { token: publicAdmin.token });
  assert.equal(v1.status, 201);
  assert.equal(v1.body.data.recorded, true);

  // Second visit same day deduped
  const v2 = await api('POST', `/api/v1/users/${owner.user.id}/visit`, { token: publicAdmin.token });
  assert.equal(v2.status, 200);
  assert.equal(v2.body.data.deduped, true);

  // Private viewer records count but must NOT appear in recentVisitors list
  const vPriv = await api('POST', `/api/v1/users/${owner.user.id}/visit`, { token: privateViewer.token });
  assert.equal(vPriv.status, 201);

  const summary = await api('GET', '/api/v1/users/me/visits?page=1&limit=10', { token: owner.token });
  assert.equal(summary.status, 200);
  assert.equal(summary.body.data.totalVisits, 2);
  assert.equal(summary.body.data.uniqueViewers, 2);
  assert.equal(summary.body.data.hiddenPrivateViews, 1);
  assert.equal(summary.body.data.recentVisitors.length, 1);
  assert.equal(summary.body.data.recentVisitors[0].viewer.id, publicAdmin.user.id);
  assert.equal(summary.body.data.recentVisitors[0].viewer.role, 'MEMBER');
  assert.notEqual(summary.body.data.recentVisitors[0].viewer.role, 'ADMIN');
});

test('frontend wiring & migration safety checks (chat->profile, connections, notifications, views)', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8');
  const userHtml = fs.readFileSync(path.join(ROOT, 'user.html'), 'utf8');
  const profileHtml = fs.readFileSync(path.join(ROOT, 'profile.html'), 'utf8');
  const dashboardHtml = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(ROOT, 'assets/js/main.js'), 'utf8');
  const stayJs = fs.readFileSync(path.join(ROOT, 'assets/js/stay.js'), 'utf8');
  const travelJs = fs.readFileSync(path.join(ROOT, 'assets/js/travel.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'assets/css/style.css'), 'utf8');
  const migrationSql = fs.readFileSync(
    path.join(ROOT, 'backend/prisma/migrations/20261230020000_phase4b_profile_visits/migration.sql'),
    'utf8'
  );

  // Chat -> profile links in list (@click.stop), header, messages, and modal
  assert.match(chatHtml, /chat\.otherUserId[\s\S]*user\.html\?id=/);
  assert.match(chatHtml, /@click\.stop/);
  assert.match(chatHtml, /activeChat\.otherUserId[\s\S]*user\.html\?id=/);
  assert.match(chatHtml, /msg\.senderId \|\| activeChat\.otherUserId/);
  assert.match(chatHtml, /reportActiveUser\(\)/);

  // User profile visit tracking + navbar auth slot
  assert.match(userHtml, /recordProfileVisit\(/);
  assert.match(userHtml, /data-nav-auth-slot/);
  assert.match(userHtml, /mobile-app-header/);
  assert.ok(!/badge.*ADMIN/i.test(userHtml));

  // Connections 3 sub-tabs + Profile Views tab in profile.html
  assert.match(profileHtml, /My Connections/);
  assert.match(profileHtml, /Incoming Requests/);
  assert.match(profileHtml, /Outgoing \/ Pending/);
  assert.match(profileHtml, /Who Viewed Your Profile/);
  assert.match(profileHtml, /cancelSentRequest/);
  assert.match(profileHtml, /blockConnectionPeer/);
  assert.match(profileHtml, /jr:connections-updated/);

  // Dashboard metrics linked to connections & views
  assert.match(dashboardHtml, /profile\.html\?tab=connections/);
  assert.match(dashboardHtml, /profile\.html\?tab=views/);

  // Roommates, PG browse host & Travel host/squad profile links
  assert.match(stayJs, /r\.userId \? `\.\.\/user\.html\?id=/);
  assert.match(stayJs, /item\.host\?\.id[\s\S]*\.\.\/user\.html\?id=/);
  assert.match(travelJs, /t\.host\.id \? `\.\.\/user\.html\?id=/);

  // Notification bell inline actions & mobile bottom sheet
  assert.match(mainJs, /data-notif-conn-action="ACCEPTED"/);
  assert.match(mainJs, /data-notif-conn-action="DECLINED"/);
  assert.match(mainJs, /jr:connections-updated/);
  assert.match(css, /jr-sheet-up/);
  assert.match(css, /jr-notif-action-btn/);

  // Additive migration safety
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS "ProfileVisit"/);
  assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS "ProfileVisit_viewerId_viewedUserId_visitDay_key"/);
  assert.ok(!/DROP\s+TABLE/i.test(migrationSql));
});
