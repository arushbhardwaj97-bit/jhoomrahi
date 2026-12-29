/**
 * JhoomRahi Chat Safety Engine
 * Blocks sharing of Phone Numbers, Email Addresses, UPI IDs, and External Links
 * to prevent brokerage scams, deposit fraud, and off-platform harassment.
 * Enforces a progressive warn/ban strike policy and logs redacted audit events.
 */

const MAX_CHAT_WARNINGS = Number(process.env.MAX_CHAT_WARNINGS) || 3;

// Phone numbers: Indian 10-digit mobile (+91/91/0 prefix, separators) & generic 10-digit numbers
const INDIAN_PHONE_REGEX = /(?<!\d)(?:\+?91[\s.\-_]?|0)?[6-9](?:[\s.\-_]?\d){9}(?!\d)/g;
const GENERIC_PHONE_REGEX = /(?<!\d)(?:\+?\d{1,3}[\s.\-_]?)?\(?\d{3}\)?[\s.\-_]?\d{3}[\s.\-_]?\d{4}(?!\d)/g;

// Email addresses: standard and common obfuscations like "name [at] gmail [dot] com"
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi;
const OBFUSCATED_EMAIL_REGEX = /[a-zA-Z0-9._%+-]+\s*(?:\[|\(|\{)?\s*at\s*(?:\]|\)|\})?\s*[a-zA-Z0-9.-]+\s*(?:\[|\(|\{)?\s*dot\s*(?:\]|\)|\})?\s*(?:com|in|org|net|edu|co\.in|io|me)/gi;

// Indian UPI IDs (handles like name@ybl, 9876543210@paytm, alice.k@okhdfcbank)
const UPI_HANDLES = [
  'upi', 'ybl', 'ibl', 'axl', 'apl', 'abfspay', 'airtel', 'axisbank', 'barodampay',
  'fbl', 'federal', 'freecharge', 'hdfcbank', 'hsbc', 'icici', 'idbi', 'ikwik',
  'indus', 'jio', 'jupiteraxis', 'kotak', 'mahb', 'naviaxis', 'niyobank',
  'okaxis', 'okhdfcbank', 'okicici', 'oksbi', 'paytm', 'pingpay', 'pnb',
  'postbank', 'pz', 'rbl', 'sbi', 'sib', 'slice', 'tapicici', 'unionbank',
  'waaxis', 'wahdfcbank', 'waicici', 'wasbi', 'yesbank', 'fam', 'ptyes', 'ptaxis', 'ptsbi', 'pthdfc',
];
const UPI_REGEX = new RegExp(
  `\\b[a-zA-Z0-9._-]{2,64}@(?:${UPI_HANDLES.join('|')})\\b`,
  'gi'
);

// Links / URLs / messaging invites (http, https, www, wa.me, t.me, bare domains)
const URL_SCHEME_REGEX = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"{}|\\^`[\]]+/gi;
const MESSAGING_LINK_REGEX = /\b(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|t\.me|telegram\.me|bit\.ly|tinyurl\.com|goo\.gl|forms\.gle|instagram\.com|ig\.me)\b(?:\/[^\s]*)?/gi;
const BARE_DOMAIN_REGEX = /\b[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.(?:com|in|co\.in|org|net|io|me|ly|app|dev|site|xyz|info|biz|gg|link|online|store|tech)(?:\/[^\s]*)?\b/gi;

const VIOLATION_LABELS = {
  PHONE: 'phone numbers',
  EMAIL: 'email addresses',
  UPI: 'UPI IDs',
  LINK: 'external links',
};

/**
 * Helper to test a global regex safely without leaking lastIndex.
 */
function matches(regex, text) {
  regex.lastIndex = 0;
  return regex.test(text);
}

/**
 * Inspects message text and detects disallowed contact/payment/link items.
 * @param {string} text
 * @returns {{ safe: boolean, violations: string[], primaryType: string|null, redactedSnippet: string }}
 */
function inspectChatMessage(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { safe: true, violations: [], primaryType: null, redactedSnippet: '' };
  }

  const violations = [];

  const hasPhone = matches(INDIAN_PHONE_REGEX, text) || matches(GENERIC_PHONE_REGEX, text);
  if (hasPhone) violations.push('PHONE');

  const hasEmail = matches(EMAIL_REGEX, text) || matches(OBFUSCATED_EMAIL_REGEX, text);
  if (hasEmail) violations.push('EMAIL');

  const hasUpi = matches(UPI_REGEX, text);
  if (hasUpi) violations.push('UPI');

  // Avoid double-flagging an email's domain part as a bare domain link
  const textWithoutEmails = text.replace(EMAIL_REGEX, ' ').replace(OBFUSCATED_EMAIL_REGEX, ' ');
  const hasLink =
    matches(URL_SCHEME_REGEX, textWithoutEmails) ||
    matches(MESSAGING_LINK_REGEX, textWithoutEmails) ||
    matches(BARE_DOMAIN_REGEX, textWithoutEmails);
  if (hasLink) violations.push('LINK');

  if (violations.length === 0) {
    return { safe: true, violations: [], primaryType: null, redactedSnippet: '' };
  }

  const redacted = redactSensitiveContent(text).slice(0, 160);
  const primaryType = violations.length > 1 ? 'MULTIPLE' : violations[0];

  return {
    safe: false,
    violations,
    primaryType,
    redactedSnippet: redacted,
  };
}

/**
 * Redacts phone numbers, emails, UPI IDs, and links so audit logs never store raw PII.
 */
function redactSensitiveContent(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(EMAIL_REGEX, '[EMAIL_REDACTED]')
    .replace(OBFUSCATED_EMAIL_REGEX, '[EMAIL_REDACTED]')
    .replace(UPI_REGEX, '[UPI_REDACTED]')
    .replace(URL_SCHEME_REGEX, '[LINK_REDACTED]')
    .replace(MESSAGING_LINK_REGEX, '[LINK_REDACTED]')
    .replace(INDIAN_PHONE_REGEX, '[PHONE_REDACTED]')
    .replace(GENERIC_PHONE_REGEX, '[PHONE_REDACTED]')
    .replace(BARE_DOMAIN_REGEX, '[LINK_REDACTED]');
}

/**
 * Backward-compatible phone detector export.
 */
function containsPhoneNumber(text) {
  if (typeof text !== 'string') return false;
  return matches(INDIAN_PHONE_REGEX, text) || matches(GENERIC_PHONE_REGEX, text);
}

/**
 * Formats a clear, user-friendly policy rejection message.
 */
function buildSafetyErrorMessage(violations, warningCount, isBanned) {
  const names = violations.map((v) => VIOLATION_LABELS[v] || v.toLowerCase()).join(', ');
  if (isBanned) {
    return `Account suspended for repeated policy violations (sharing ${names}). Contact support if you believe this is a mistake.`;
  }
  const remaining = Math.max(0, MAX_CHAT_WARNINGS - warningCount);
  if (remaining === 0) {
    return `Sharing ${names} is strictly blocked on JhoomRahi. Final warning (${warningCount}/${MAX_CHAT_WARNINGS}): your next violation will suspend your account.`;
  }
  return `Sharing ${names} is blocked for your safety. Warning ${warningCount}/${MAX_CHAT_WARNINGS} — ${remaining} warning(s) left before account suspension. Use Masked Call instead.`;
}

/**
 * Checks a chat message, persists an audit event if unsafe, updates warning/ban state,
 * and emits an in-app SAFETY_WARNING notification.
 */
async function enforceChatSafety(prisma, user, text, chatId = null) {
  const check = inspectChatMessage(text);
  if (check.safe) {
    return { blocked: false, violations: [], actionTaken: null };
  }

  const nextWarningCount = (Number(user.warningCount) || 0) + 1;
  const shouldBan = nextWarningCount > MAX_CHAT_WARNINGS;
  const actionTaken = shouldBan ? 'BAN' : 'WARNING';
  const banReason = shouldBan
    ? `Auto-suspended after exceeding ${MAX_CHAT_WARNINGS} chat safety warnings (${check.primaryType}).`
    : undefined;

  try {
    await prisma.$transaction([
      prisma.chatSafetyEvent.create({
        data: {
          userId: user.id,
          chatId,
          violationType: check.primaryType,
          snippetRedacted: check.redactedSnippet,
          actionTaken,
        },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: shouldBan
          ? {
              warningCount: nextWarningCount,
              isBanned: true,
              bannedAt: new Date(),
              banReason,
            }
          : {
              warningCount: nextWarningCount,
            },
      }),
      prisma.notification.create({
        data: {
          userId: user.id,
          type: 'SAFETY_WARNING',
          title: shouldBan ? 'Account suspended for safety violations' : `Chat Safety Warning (${nextWarningCount}/${MAX_CHAT_WARNINGS})`,
          message: buildSafetyErrorMessage(check.violations, nextWarningCount, shouldBan),
          link: '/profile.html',
          metadata: {
            violations: check.violations,
            warningCount: nextWarningCount,
            actionTaken,
          },
        },
      }),
    ]);
  } catch (err) {
    console.error('[ChatSafety] Failed to persist safety event:', err.message);
  }

  return {
    blocked: true,
    violations: check.violations,
    primaryType: check.primaryType,
    actionTaken,
    warningCount: nextWarningCount,
    isBanned: shouldBan,
    message: buildSafetyErrorMessage(check.violations, nextWarningCount, shouldBan),
  };
}

module.exports = {
  MAX_CHAT_WARNINGS,
  inspectChatMessage,
  redactSensitiveContent,
  containsPhoneNumber,
  buildSafetyErrorMessage,
  enforceChatSafety,
};
