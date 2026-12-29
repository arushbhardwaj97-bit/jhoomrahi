/**
 * XSS & input sanitization utilities for user-generated text.
 * Strips dangerous HTML/script payloads and control bytes while preserving
 * legitimate plain-text punctuation, Unicode, and emojis.
 */

const SCRIPT_STYLE_BLOCK_REGEX = /<(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\/\1>/gi;
const SELF_CLOSING_DANGEROUS_REGEX = /<(script|style|iframe|object|embed|svg|math|link|meta|base)[^>]*\/?>/gi;
const HTML_TAG_REGEX = /<\/?[a-zA-Z!][^>]*>/g;
const INLINE_EVENT_HANDLER_REGEX = /\bon[a-z]{2,20}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_REGEX = /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi;
// Preserve \t (0x09), \n (0x0a), \r (0x0d)
const CONTROL_CHARS_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

const DEFAULT_SKIP_KEYS = new Set([
  'password',
  'newPassword',
  'confirmPassword',
  'securityAnswer1',
  'securityAnswer2',
  'resetToken',
  'signupToken',
  'otp',
  'otpCode',
  'avatar',
  'image',
  'images',
  'coverImage',
  'coverImg',
  'csrfToken',
  'email',
]);

/**
 * HTML-escapes special characters for contexts where HTML rendering occurs.
 * @param {string} input
 * @returns {string}
 */
const escapeHtml = (input) =>
  String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Strips script/style blocks, HTML tags, inline JS handlers, dangerous URI schemes,
 * and null/control characters from user-supplied text.
 * @param {string} input
 * @returns {string}
 */
const sanitizeText = (input) => {
  if (typeof input !== 'string') return input;
  // Skip data URIs for images (handled by uploadSecurity)
  if (/^data:image\//i.test(input.trim())) return input.trim();

  let out = input
    .replace(CONTROL_CHARS_REGEX, '')
    .replace(SCRIPT_STYLE_BLOCK_REGEX, '')
    .replace(SELF_CLOSING_DANGEROUS_REGEX, '')
    .replace(HTML_TAG_REGEX, '')
    .replace(INLINE_EVENT_HANDLER_REGEX, '')
    .replace(DANGEROUS_URI_REGEX, '');

  // Second pass handles nested evasion like `<scr<script>ipt>`
  if (HTML_TAG_REGEX.test(out)) {
    out = out.replace(HTML_TAG_REGEX, '');
  }

  return out;
};

/**
 * Recursively sanitizes string fields in a request payload/object.
 * Never mutates skipped keys (passwords, tokens, image data URIs, emails).
 * @param {any} value
 * @param {Set<string>} [skipKeys]
 * @returns {any}
 */
const sanitizeDeep = (value, skipKeys = DEFAULT_SKIP_KEYS) => {
  if (typeof value === 'string') {
    return sanitizeText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item, skipKeys));
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      clean[k] = skipKeys.has(k) ? v : sanitizeDeep(v, skipKeys);
    }
    return clean;
  }
  return value;
};

/**
 * Express middleware that sanitizes req.body and req.query against XSS & prototype pollution.
 */
const xssSanitizeMiddleware = (req, res, next) => {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeDeep(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeDeep(req.query);
  }
  return next();
};

module.exports = {
  escapeHtml,
  sanitizeText,
  sanitizeDeep,
  xssSanitizeMiddleware,
  DEFAULT_SKIP_KEYS,
};
