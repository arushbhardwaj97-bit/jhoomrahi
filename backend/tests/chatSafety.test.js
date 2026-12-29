const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CHAT_WARNINGS,
  inspectChatMessage,
  redactSensitiveContent,
  containsPhoneNumber,
  enforceChatSafety,
} = require('../src/utils/chatSafety');

test('detects Indian & formatted phone numbers', () => {
  const positives = [
    'Call me at 9876543210',
    'My number is +91 98765 43210',
    'Reach on 098765-43210',
    'Ping 98765.43210 anytime',
    'US format (415) 555-2671',
  ];
  for (const msg of positives) {
    const res = inspectChatMessage(msg);
    assert.equal(res.safe, false, `Expected unsafe for: ${msg}`);
    assert.ok(res.violations.includes('PHONE'), `Expected PHONE for: ${msg}`);
    assert.equal(containsPhoneNumber(msg), true);
  }
});

test('detects email addresses including obfuscated forms', () => {
  const positives = [
    'Mail me at alice.sharma@gmail.com',
    'Contact owner_22@college.co.in',
    'Reach me at bob [at] yahoo [dot] com',
    'rohan(at)outlook(dot)in',
  ];
  for (const msg of positives) {
    const res = inspectChatMessage(msg);
    assert.equal(res.safe, false, `Expected unsafe for: ${msg}`);
    assert.ok(res.violations.includes('EMAIL'), `Expected EMAIL for: ${msg}`);
  }
});

test('detects Indian UPI IDs', () => {
  const positives = [
    'Send token to rahul@ybl',
    'Pay advance on meena.k@okhdfcbank',
    'UPI is 9811223344@paytm',
    'Transfer to flatowner@oksbi',
  ];
  for (const msg of positives) {
    const res = inspectChatMessage(msg);
    assert.equal(res.safe, false, `Expected unsafe for: ${msg}`);
    assert.ok(res.violations.includes('UPI'), `Expected UPI for: ${msg}`);
  }
});

test('detects external URLs, WhatsApp, Telegram & bare domains', () => {
  const positives = [
    'Join https://example.com/flat-tour',
    'Check www.scam-broker.in',
    'Ping me on wa.me/919876543210',
    'Join t.me/mygroup',
    'Open bit.ly/3abcXYZ',
    'Visit mylistings.com',
  ];
  for (const msg of positives) {
    const res = inspectChatMessage(msg);
    assert.equal(res.safe, false, `Expected unsafe for: ${msg}`);
    assert.ok(res.violations.includes('LINK'), `Expected LINK for: ${msg}`);
  }
});

test('allows normal conversation without false positives', () => {
  const safeMessages = [
    'Hi! Is the HSR Sector 2 room still available?',
    'Rent is ₹14,500/mo with 1 month deposit.',
    '24x7 geyser, RO water, and 300Mbps Wi-Fi included.',
    'Move-in date works for 2026-12-30 around 10:30 AM.',
    'Great! Let us do a Masked Call inside JhoomRahi tomorrow.',
    'Just 500m from GTB Nagar metro gate 2.',
  ];
  for (const msg of safeMessages) {
    const res = inspectChatMessage(msg);
    assert.equal(res.safe, true, `False positive on: ${msg} (${res.violations.join(',')})`);
  }
});

test('redacts sensitive content so logs never contain raw PII', () => {
  const raw = 'Call 9876543210 or mail alice@gmail.com or pay bob@ybl at https://evil.com';
  const redacted = redactSensitiveContent(raw);
  assert.ok(!redacted.includes('9876543210'));
  assert.ok(!redacted.includes('alice@gmail.com'));
  assert.ok(!redacted.includes('bob@ybl'));
  assert.ok(!redacted.includes('https://evil.com'));
});

test('enforces progressive warn/ban strike policy', async () => {
  const events = [];
  const notifications = [];
  const userState = { id: 'u1', warningCount: 0, isBanned: false };

  const mockPrisma = {
    $transaction: async (ops) => Promise.all(ops),
    chatSafetyEvent: {
      create: async ({ data }) => {
        events.push(data);
        return data;
      },
    },
    user: {
      update: async ({ data }) => {
        Object.assign(userState, data);
        return userState;
      },
    },
    notification: {
      create: async ({ data }) => {
        notifications.push(data);
        return data;
      },
    },
  };

  for (let i = 1; i <= MAX_CHAT_WARNINGS; i++) {
    const result = await enforceChatSafety(mockPrisma, userState, 'Pay me at fraud@ybl', 'c1');
    assert.equal(result.blocked, true);
    assert.equal(result.actionTaken, 'WARNING');
    assert.equal(result.isBanned, false);
    assert.equal(result.warningCount, i);
  }

  // Strike MAX_CHAT_WARNINGS + 1 triggers automatic ban
  const banResult = await enforceChatSafety(mockPrisma, userState, 'Call 9876543210', 'c1');
  assert.equal(banResult.blocked, true);
  assert.equal(banResult.actionTaken, 'BAN');
  assert.equal(banResult.isBanned, true);
  assert.equal(userState.isBanned, true);
  assert.equal(events.length, MAX_CHAT_WARNINGS + 1);
  assert.equal(notifications.length, MAX_CHAT_WARNINGS + 1);
});
