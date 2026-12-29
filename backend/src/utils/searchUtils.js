/**
 * Global Search Utilities
 * Strict query sanitization, prefix tsquery building, ranking normalization,
 * privacy/ADMIN-role masking, URL mapping, and grouped suggestion shaping.
 */

const { sanitizeText } = require('./sanitize');
const { sanitizePublicRole } = require('./userSelect');

const VALID_SEARCH_TYPES = Object.freeze([
  'all',
  'users',
  'pgs',
  'roommates',
  'trips',
  'communities',
]);

const MAX_SEARCH_QUERY_LEN = 100;
const MIN_SEARCH_QUERY_LEN = 2;
const MAX_SEARCH_LIMIT = 20;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SUGGESTIONS_PER_GROUP = 5;

/**
 * Strips HTML/XSS, SQL/tsquery metacharacters, wildcards, regex operators,
 * control characters, and collapses whitespace so search terms are safe
 * plain text for both PostgreSQL full-text and pg_trgm queries.
 *
 * @param {unknown} raw
 * @returns {string}
 */
const sanitizeSearchQuery = (raw) => {
  if (typeof raw !== 'string') return '';
  let q = sanitizeText(raw);
  // Remove SQL comments, quotes, wildcard/tsquery/regex control chars while keeping Unicode letters, numbers, spaces, hyphen
  q = q
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/--|\/\*|\*\//g, ' ')
    .replace(/[%_\\;'"`(){}\[\]<>|&!:*^~$#@+=?/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (q.length > MAX_SEARCH_QUERY_LEN) {
    q = q.slice(0, MAX_SEARCH_QUERY_LEN).trim();
  }
  return q;
};

/**
 * Normalizes the `type` query filter.
 * @param {unknown} raw
 * @returns {'all'|'users'|'pgs'|'roommates'|'trips'|'communities'}
 */
const normalizeSearchType = (raw) => {
  const val = String(raw || 'all').trim().toLowerCase();
  if (VALID_SEARCH_TYPES.includes(val)) return val;
  return 'all';
};

/**
 * Builds a safe prefix `to_tsquery` expression from already-sanitized input.
 * Every token is restricted strictly to ASCII/alphanumeric characters so
 * Postgres `to_tsquery('english', $1)` can never raise a syntax error.
 *
 * @param {string} sanitizedQuery
 * @returns {string} e.g. "koramangala:* & pg:*" or ""
 */
const buildPrefixTsQuery = (sanitizedQuery) => {
  const tokens = String(sanitizedQuery || '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 6);

  if (tokens.length === 0) return '';
  return tokens.map((t) => `${t}:*`).join(' & ');
};

/**
 * Clamps page/limit with hard max of 20 per page for global search.
 * @param {{ page?: unknown, limit?: unknown }} query
 */
const getSearchPagination = (query = {}) => {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(rawLimit)))
      : DEFAULT_SEARCH_LIMIT;
  const offset = (page - 1) * limit;
  return { page, limit, offset };
};

/**
 * Computes destination page URL for any search entity.
 * @param {string} type - Singular or plural entity type
 * @param {string} id
 * @returns {string}
 */
const buildSearchResultUrl = (type, id) => {
  const encodedId = encodeURIComponent(String(id || ''));
  switch (String(type || '').toLowerCase()) {
    case 'user':
    case 'users':
      return `user.html?id=${encodedId}`;
    case 'pg':
    case 'pgs':
      return `stay/detail.html?id=${encodedId}`;
    case 'roommate':
    case 'roommates':
      return `user.html?id=${encodedId}`;
    case 'trip':
    case 'trips':
      return `travel/detail.html?id=${encodedId}`;
    case 'community':
    case 'communities':
      return `community.html?id=${encodedId}`;
    default:
      return 'dashboard.html';
  }
};

/**
 * Computes deterministic JS-side trigram similarity (mirrors pg_trgm semantics)
 * useful for ranking verification and tests.
 * @param {string} a
 * @param {string} b
 * @returns {number} 0..1
 */
const trigramSimilarity = (a, b) => {
  const toTrigrams = (str) => {
    const clean = `  ${String(str || '').toLowerCase().trim()} `;
    if (clean.length < 3) return new Set();
    const set = new Set();
    for (let i = 0; i <= clean.length - 3; i += 1) {
      set.add(clean.slice(i, i + 3));
    }
    return set;
  };
  const setA = toTrigrams(a);
  const setB = toTrigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const g of setA) {
    if (setB.has(g)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
};

/**
 * Computes a unified ranking score matching the SQL ranking formula:
 * exact match > prefix match > partial/word match > fuzzy trigram similarity.
 */
const computeSearchRank = ({
  query,
  primaryText = '',
  secondaryText = '',
  tsRank = 0,
  wordSimilarity = null,
  similarity = null,
}) => {
  const q = sanitizeSearchQuery(query).toLowerCase();
  const primary = String(primaryText || '').toLowerCase().trim();
  const combined = `${primary} ${String(secondaryText || '').toLowerCase()}`.trim();
  if (!q || !combined) return 0;

  let score = 0;
  let matchTier = 'fuzzy';

  if (primary === q) {
    score += 100;
    matchTier = 'exact';
  } else if (primary.startsWith(q)) {
    score += 40;
    matchTier = 'prefix';
  } else if (combined.split(/\s+/).some((w) => w === q)) {
    score += 24;
    matchTier = 'partial';
  } else if (combined.includes(q)) {
    score += 16;
    matchTier = 'partial';
  }

  const fts = Number(tsRank) || 0;
  if (fts > 0) {
    score += 15 + fts * 20;
    if (matchTier === 'fuzzy') matchTier = 'fulltext';
  }

  const ws =
    wordSimilarity !== null && wordSimilarity !== undefined
      ? Number(wordSimilarity)
      : Math.max(...combined.split(/\s+/).map((w) => trigramSimilarity(q, w)), 0);
  const sim =
    similarity !== null && similarity !== undefined
      ? Number(similarity)
      : trigramSimilarity(q, primary || combined);

  score += ws * 18 + sim * 12;

  return {
    score: Number(score.toFixed(4)),
    matchTier,
  };
};

/**
 * Shapes raw/mapped search result rows into grouped dropdown suggestions.
 * Guarantees safe role masking and consistent keys even when empty.
 */
const buildGroupedSuggestions = (items = [], perGroupLimit = MAX_SUGGESTIONS_PER_GROUP) => {
  const groups = {
    users: [],
    pgs: [],
    roommates: [],
    trips: [],
    communities: [],
  };

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key =
      item.entityType === 'user'
        ? 'users'
        : item.entityType === 'pg'
        ? 'pgs'
        : item.entityType === 'roommate'
        ? 'roommates'
        : item.entityType === 'trip'
        ? 'trips'
        : item.entityType === 'community'
        ? 'communities'
        : null;

    if (!key || groups[key].length >= perGroupLimit) continue;

    groups[key].push({
      id: item.id,
      entityType: item.entityType,
      title: item.title,
      subtitle: item.subtitle || '',
      city: item.city || null,
      image: item.image || null,
      badge: item.badge || null,
      url: item.url || buildSearchResultUrl(item.entityType, item.id),
      isVerified: Boolean(item.isVerified),
      matchTier: item.matchTier || 'fuzzy',
      score: Number(item.score || 0),
    });
  }

  return groups;
};

/**
 * Defense-in-depth sanitizer for any search result row referencing a user/role.
 */
const sanitizeSearchRow = (row) => {
  if (!row || typeof row !== 'object') return row;
  const copy = { ...row };
  if ('role' in copy) {
    copy.role = sanitizePublicRole(copy.role);
  }
  if (copy.entityType === 'user' && copy.isPrivate) {
    copy.snippet = null;
  }
  if ('showCity' in copy) {
    if (!copy.showCity) copy.city = null;
    delete copy.showCity;
  }
  delete copy.password;
  delete copy.email;
  delete copy.securityAnswer1;
  delete copy.securityAnswer2;
  delete copy.isBanned;
  delete copy.banReason;
  delete copy.isPrivate;
  return copy;
};

/**
 * Determines match tier label from raw SQL boolean flags/score.
 */
const resolveMatchTier = (row) => {
  if (row.isExact) return 'exact';
  if (row.isPrefix) return 'prefix';
  if (row.isFulltext) return 'partial';
  return 'fuzzy';
};

module.exports = {
  VALID_SEARCH_TYPES,
  MIN_SEARCH_QUERY_LEN,
  MAX_SEARCH_QUERY_LEN,
  MAX_SEARCH_LIMIT,
  DEFAULT_SEARCH_LIMIT,
  MAX_SUGGESTIONS_PER_GROUP,
  sanitizeSearchQuery,
  normalizeSearchType,
  buildPrefixTsQuery,
  getSearchPagination,
  buildSearchResultUrl,
  trigramSimilarity,
  computeSearchRank,
  buildGroupedSuggestions,
  sanitizeSearchRow,
  resolveMatchTier,
};
