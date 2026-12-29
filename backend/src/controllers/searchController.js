const { Prisma } = require('@prisma/client');
const prisma = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const { getBlockedUserIds } = require('../utils/blocks');
const { sanitizePublicRole } = require('../utils/userSelect');
const { buildPaginationMeta } = require('../utils/pagination');
const { getOrSetCache, buildCacheKey } = require('../utils/cache');
const {
  MAX_SEARCH_LIMIT,
  buildPrefixTsQuery,
  getSearchPagination,
  buildSearchResultUrl,
  buildGroupedSuggestions,
  sanitizeSearchRow,
  resolveMatchTier,
} = require('../utils/searchUtils');

const TRGM_SIMILARITY_THRESHOLD = '0.22';
const TRGM_WORD_SIMILARITY_THRESHOLD = '0.32';

/**
 * Helper to build a safe parameterized PostgreSQL exclusion clause for user IDs.
 * Never interpolates untrusted strings.
 */
const buildExcludedUsersSql = (columnSql, excludedIds) => {
  if (!Array.isArray(excludedIds) || excludedIds.length === 0) {
    return Prisma.sql`TRUE`;
  }
  return Prisma.sql`${columnSql} <> ALL(${excludedIds}::text[])`;
};

/**
 * Builds the tsvector OR trigram condition for a given expression pair.
 * Matches the GIN indexes defined in 20261230010000_phase4_global_search_indexes.
 */
const buildTsMatchSql = (tsvSql, q, prefixTsQuery) => {
  if (prefixTsQuery) {
    return Prisma.sql`(
      (${tsvSql}) @@ plainto_tsquery('english', ${q})
      OR (${tsvSql}) @@ to_tsquery('english', ${prefixTsQuery})
    )`;
  }
  return Prisma.sql`(${tsvSql}) @@ plainto_tsquery('english', ${q})`;
};

/**
 * Executes indexed User search using User_search_tsv_idx + User_search_doc_trgm_idx.
 * Respects isBanned, UserBlock, isPrivate, showCity (no city inference!), and masks ADMIN role.
 */
async function searchUsersEntity(tx, { q, qLower, prefixTsQuery, excludedIds, limit, offset }) {
  const userTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(u."name", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(u."city", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(u."college", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(u."bio", '')), 'C')
  )`;
  const userDoc = Prisma.sql`lower(
    coalesce(u."name", '') || ' ' ||
    coalesce(u."city", '') || ' ' ||
    coalesce(u."college", '') || ' ' ||
    coalesce(u."bio", '')
  )`;

  // Privacy-safe document excludes hidden city & private bio so search cannot leak them.
  const userPublicTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(u."name", '')), 'A') ||
    (CASE WHEN u."showCity" = true THEN setweight(to_tsvector('english', coalesce(u."city", '')), 'B') ELSE ''::tsvector END) ||
    setweight(to_tsvector('english', coalesce(u."college", '')), 'B') ||
    (CASE WHEN u."isPrivate" = false THEN setweight(to_tsvector('english', coalesce(u."bio", '')), 'C') ELSE ''::tsvector END)
  )`;
  const userPublicDoc = Prisma.sql`lower(
    coalesce(u."name", '') || ' ' ||
    (CASE WHEN u."showCity" = true THEN coalesce(u."city", '') ELSE '' END) || ' ' ||
    coalesce(u."college", '') || ' ' ||
    (CASE WHEN u."isPrivate" = false THEN coalesce(u."bio", '') ELSE '' END)
  )`;

  const notBlocked = buildExcludedUsersSql(Prisma.sql`u."id"`, excludedIds);
  const tsMatch = buildTsMatchSql(userTsv, q, prefixTsQuery);
  const publicTsMatch = buildTsMatchSql(userPublicTsv, q, prefixTsQuery);

  const whereSql = Prisma.sql`
    u."isBanned" = false
    AND ${notBlocked}
    AND (
      ${tsMatch}
      OR ${qLower} <% (${userDoc})
      OR (${userDoc}) % ${qLower}
    )
    AND (
      ${publicTsMatch}
      OR ${qLower} <% (${userPublicDoc})
      OR (${userPublicDoc}) % ${qLower}
    )
  `;

  const scoreSql = Prisma.sql`(
    (CASE WHEN lower(u."name") = ${qLower} THEN 100.0
          WHEN u."showCity" = true AND lower(coalesce(u."city", '')) = ${qLower} THEN 85.0
          ELSE 0.0 END)
    + (CASE WHEN starts_with(lower(u."name"), ${qLower}) THEN 40.0
            WHEN u."showCity" = true AND starts_with(lower(coalesce(u."city", '')), ${qLower}) THEN 25.0
            ELSE 0.0 END)
    + (CASE WHEN ${publicTsMatch} THEN 15.0 + ts_rank_cd(${userPublicTsv}, plainto_tsquery('english', ${q})) * 20.0 ELSE 0.0 END)
    + word_similarity(${qLower}, ${userPublicDoc}) * 18.0
    + similarity(${qLower}, lower(u."name")) * 12.0
  )`;

  const [rows, countRows] = await Promise.all([
    tx.$queryRaw(Prisma.sql`
      SELECT
        u."id",
        u."name",
        u."avatar",
        CASE WHEN UPPER(u."role"::text) IN ('ADMIN', 'SUPERADMIN') THEN 'MEMBER' ELSE u."role"::text END AS "role",
        CASE WHEN u."showCity" = true THEN u."city" ELSE NULL END AS "city",
        u."college",
        CASE WHEN u."isPrivate" = false THEN u."bio" ELSE NULL END AS "bio",
        u."isVerified",
        u."trustScore",
        u."isPrivate",
        u."showCity",
        u."updatedAt",
        (lower(u."name") = ${qLower}) AS "isExact",
        starts_with(lower(u."name"), ${qLower}) AS "isPrefix",
        (${publicTsMatch}) AS "isFulltext",
        ${scoreSql} AS "score"
      FROM "User" u
      WHERE ${whereSql}
      ORDER BY "score" DESC, u."isVerified" DESC, u."trustScore" DESC, u."updatedAt" DESC
      LIMIT ${limit}
      OFFSET ${offset}
    `),
    tx.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM "User" u
      WHERE ${whereSql}
    `),
  ]);

  const mapped = (Array.isArray(rows) ? rows : []).map((r) => {
    const safeRole = sanitizePublicRole(r.role);
    const city = r.showCity === false ? null : r.city || null;
    const roleLabel =
      safeRole === 'STUDENT'
        ? 'Student'
        : safeRole === 'PROFESSIONAL'
        ? 'Professional'
        : safeRole === 'OWNER'
        ? 'Property Owner'
        : 'Member';
    return sanitizeSearchRow({
      id: r.id,
      entityType: 'user',
      title: r.name,
      subtitle: [roleLabel, r.college || null, city].filter(Boolean).join(' • '),
      snippet: r.isPrivate ? null : r.bio || null,
      city,
      role: safeRole,
      image: r.avatar || null,
      badge: roleLabel,
      isVerified: Boolean(r.isVerified),
      trustScore: r.trustScore ?? 50,
      showCity: r.showCity,
      isPrivate: r.isPrivate,
      url: buildSearchResultUrl('user', r.id),
      matchTier: resolveMatchTier(r),
      score: Number(Number(r.score || 0).toFixed(4)),
      updatedAt: r.updatedAt,
    });
  });

  return {
    items: mapped,
    total: Number(countRows?.[0]?.total || 0),
  };
}

/**
 * Executes indexed PG search using PG_search_tsv_idx + PG_search_doc_trgm_idx.
 * Respects moderationStatus = 'APPROVED', owner isBanned = false, and UserBlock.
 */
async function searchPgsEntity(tx, { q, qLower, prefixTsQuery, excludedIds, limit, offset }) {
  const pgTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(p."title", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(p."tagline", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(p."city", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(p."area", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(p."type", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(p."description", '')), 'C')
  )`;
  const pgDoc = Prisma.sql`lower(
    coalesce(p."title", '') || ' ' ||
    coalesce(p."tagline", '') || ' ' ||
    coalesce(p."type", '') || ' ' ||
    coalesce(p."city", '') || ' ' ||
    coalesce(p."area", '') || ' ' ||
    coalesce(p."description", '')
  )`;

  const notBlocked = buildExcludedUsersSql(Prisma.sql`p."ownerId"`, excludedIds);
  const tsMatch = buildTsMatchSql(pgTsv, q, prefixTsQuery);

  const whereSql = Prisma.sql`
    p."moderationStatus" = 'APPROVED'
    AND owner."isBanned" = false
    AND ${notBlocked}
    AND (
      ${tsMatch}
      OR ${qLower} <% (${pgDoc})
      OR (${pgDoc}) % ${qLower}
    )
  `;

  const scoreSql = Prisma.sql`(
    (CASE WHEN lower(p."title") = ${qLower} THEN 100.0
          WHEN lower(p."area") = ${qLower} OR lower(p."city") = ${qLower} THEN 85.0
          ELSE 0.0 END)
    + (CASE WHEN starts_with(lower(p."title"), ${qLower}) THEN 40.0
            WHEN starts_with(lower(p."area"), ${qLower}) OR starts_with(lower(p."city"), ${qLower}) THEN 28.0
            ELSE 0.0 END)
    + (CASE WHEN ${tsMatch} THEN 15.0 + ts_rank_cd(${pgTsv}, plainto_tsquery('english', ${q})) * 20.0 ELSE 0.0 END)
    + word_similarity(${qLower}, ${pgDoc}) * 18.0
    + similarity(${qLower}, lower(p."title")) * 12.0
  )`;

  const [rows, countRows] = await Promise.all([
    tx.$queryRaw(Prisma.sql`
      SELECT
        p."id",
        p."title",
        p."tagline",
        p."type",
        p."city",
        p."area",
        p."rent",
        p."images",
        p."description",
        p."isVerified",
        p."rating",
        p."updatedAt",
        (lower(p."title") = ${qLower} OR lower(p."city") = ${qLower} OR lower(p."area") = ${qLower}) AS "isExact",
        (starts_with(lower(p."title"), ${qLower}) OR starts_with(lower(p."area"), ${qLower}) OR starts_with(lower(p."city"), ${qLower})) AS "isPrefix",
        (${tsMatch}) AS "isFulltext",
        ${scoreSql} AS "score"
      FROM "PG" p
      INNER JOIN "User" owner ON owner."id" = p."ownerId"
      WHERE ${whereSql}
      ORDER BY "score" DESC, p."isVerified" DESC, p."rating" DESC, p."updatedAt" DESC
      LIMIT ${limit}
      OFFSET ${offset}
    `),
    tx.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM "PG" p
      INNER JOIN "User" owner ON owner."id" = p."ownerId"
      WHERE ${whereSql}
    `),
  ]);

  const mapped = (Array.isArray(rows) ? rows : []).map((r) =>
    sanitizeSearchRow({
      id: r.id,
      entityType: 'pg',
      title: r.title,
      subtitle: [r.area, r.city, r.rent ? `₹${Number(r.rent).toLocaleString('en-IN')}/mo` : null]
        .filter(Boolean)
        .join(' • '),
      snippet: r.tagline || r.description || null,
      city: r.city || null,
      area: r.area || null,
      rent: r.rent ?? null,
      rating: r.rating ?? 0,
      image: Array.isArray(r.images) && r.images.length > 0 ? r.images[0] : null,
      badge: r.type || 'PG',
      isVerified: Boolean(r.isVerified),
      url: buildSearchResultUrl('pg', r.id),
      matchTier: resolveMatchTier(r),
      score: Number(Number(r.score || 0).toFixed(4)),
      updatedAt: r.updatedAt,
    })
  );

  return {
    items: mapped,
    total: Number(countRows?.[0]?.total || 0),
  };
}

/**
 * Executes indexed RoommateProfile search using RoommateProfile_search_tsv_idx +
 * RoommateProfile_search_doc_trgm_idx + User_name_trgm_idx.
 */
async function searchRoommatesEntity(tx, { q, qLower, prefixTsQuery, excludedIds, limit, offset }) {
  const rmTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(r."city", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(r."sleepHabit", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(r."foodHabit", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(r."cleanliness", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(r."bio", '')), 'C')
  )`;
  const rmDoc = Prisma.sql`lower(
    coalesce(r."city", '') || ' ' ||
    coalesce(r."bio", '') || ' ' ||
    coalesce(r."sleepHabit", '') || ' ' ||
    coalesce(r."foodHabit", '') || ' ' ||
    coalesce(r."cleanliness", '')
  )`;

  const notBlocked = buildExcludedUsersSql(Prisma.sql`r."userId"`, excludedIds);
  const tsMatch = buildTsMatchSql(rmTsv, q, prefixTsQuery);
  const userNameMatch = Prisma.sql`(
    lower(u."name") % ${qLower}
    OR ${qLower} <% lower(u."name")
    OR setweight(to_tsvector('english', coalesce(u."name", '')), 'A') @@ plainto_tsquery('english', ${q})
  )`;

  const whereSql = Prisma.sql`
    r."moderationStatus" = 'APPROVED'
    AND u."isBanned" = false
    AND ${notBlocked}
    AND (
      ${tsMatch}
      OR ${qLower} <% (${rmDoc})
      OR (${rmDoc}) % ${qLower}
      OR ${userNameMatch}
    )
    AND (
      u."isPrivate" = false
      OR ${userNameMatch}
      OR (u."showCity" = true AND (
        lower(coalesce(r."city", '')) % ${qLower}
        OR ${qLower} <% lower(coalesce(r."city", ''))
        OR to_tsvector('english', coalesce(r."city", '')) @@ plainto_tsquery('english', ${q})
      ))
    )
  `;

  const scoreSql = Prisma.sql`(
    (CASE WHEN lower(u."name") = ${qLower} THEN 100.0
          WHEN u."showCity" = true AND lower(coalesce(r."city", '')) = ${qLower} THEN 80.0
          ELSE 0.0 END)
    + (CASE WHEN starts_with(lower(u."name"), ${qLower}) THEN 38.0
            WHEN u."showCity" = true AND starts_with(lower(coalesce(r."city", '')), ${qLower}) THEN 25.0
            ELSE 0.0 END)
    + (CASE WHEN ${tsMatch} THEN 15.0 + ts_rank_cd(${rmTsv}, plainto_tsquery('english', ${q})) * 20.0 ELSE 0.0 END)
    + word_similarity(${qLower}, ${rmDoc}) * 18.0
    + similarity(${qLower}, lower(u."name")) * 14.0
  )`;

  const [rows, countRows] = await Promise.all([
    tx.$queryRaw(Prisma.sql`
      SELECT
        r."id",
        r."userId",
        CASE WHEN u."showCity" = true THEN r."city" ELSE NULL END AS "city",
        r."budget",
        r."sleepHabit",
        r."foodHabit",
        r."cleanliness",
        r."hasFlat",
        CASE WHEN u."isPrivate" = false THEN r."bio" ELSE NULL END AS "bio",
        u."name" AS "userName",
        u."avatar" AS "userAvatar",
        u."isVerified" AS "userIsVerified",
        u."showCity",
        u."isPrivate",
        CASE WHEN UPPER(u."role"::text) IN ('ADMIN', 'SUPERADMIN') THEN 'MEMBER' ELSE u."role"::text END AS "role",
        r."updatedAt",
        (lower(u."name") = ${qLower}) AS "isExact",
        (starts_with(lower(u."name"), ${qLower}) OR (u."showCity" = true AND starts_with(lower(coalesce(r."city", '')), ${qLower}))) AS "isPrefix",
        (${tsMatch}) AS "isFulltext",
        ${scoreSql} AS "score"
      FROM "RoommateProfile" r
      INNER JOIN "User" u ON u."id" = r."userId"
      WHERE ${whereSql}
      ORDER BY "score" DESC, u."isVerified" DESC, r."updatedAt" DESC
      LIMIT ${limit}
      OFFSET ${offset}
    `),
    tx.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM "RoommateProfile" r
      INNER JOIN "User" u ON u."id" = r."userId"
      WHERE ${whereSql}
    `),
  ]);

  const mapped = (Array.isArray(rows) ? rows : []).map((r) => {
    const city = r.showCity === false ? null : r.city || null;
    const budgetText = r.budget ? `₹${Number(r.budget).toLocaleString('en-IN')}/mo` : null;
    return sanitizeSearchRow({
      id: r.id,
      userId: r.userId,
      entityType: 'roommate',
      title: `${r.userName}${r.hasFlat ? ' • Has Flat' : ''}`,
      subtitle: [city, budgetText, String(r.sleepHabit || '').replace(/_/g, ' ')].filter(Boolean).join(' • '),
      snippet: r.isPrivate ? null : r.bio || null,
      city,
      role: sanitizePublicRole(r.role),
      budget: r.budget ?? null,
      hasFlat: Boolean(r.hasFlat),
      image: r.userAvatar || null,
      badge: 'Roommate',
      isVerified: Boolean(r.userIsVerified),
      showCity: r.showCity,
      isPrivate: r.isPrivate,
      url: buildSearchResultUrl('roommate', r.userId),
      matchTier: resolveMatchTier(r),
      score: Number(Number(r.score || 0).toFixed(4)),
      updatedAt: r.updatedAt,
    });
  });

  return {
    items: mapped,
    total: Number(countRows?.[0]?.total || 0),
  };
}

/**
 * Executes indexed Trip search using Trip_search_tsv_idx + Trip_search_doc_trgm_idx.
 */
async function searchTripsEntity(tx, { q, qLower, prefixTsQuery, excludedIds, limit, offset }) {
  const tripTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(t."title", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(t."destination", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(t."originCity", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(t."vibe", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(t."transportMode", '')), 'C') ||
    setweight(to_tsvector('english', coalesce(t."description", '')), 'C')
  )`;
  const tripDoc = Prisma.sql`lower(
    coalesce(t."title", '') || ' ' ||
    coalesce(t."destination", '') || ' ' ||
    coalesce(t."originCity", '') || ' ' ||
    coalesce(t."vibe", '') || ' ' ||
    coalesce(t."transportMode", '') || ' ' ||
    coalesce(t."description", '')
  )`;

  const notBlocked = buildExcludedUsersSql(Prisma.sql`t."hostId"`, excludedIds);
  const tsMatch = buildTsMatchSql(tripTsv, q, prefixTsQuery);

  const whereSql = Prisma.sql`
    t."moderationStatus" = 'APPROVED'
    AND host."isBanned" = false
    AND ${notBlocked}
    AND (
      ${tsMatch}
      OR ${qLower} <% (${tripDoc})
      OR (${tripDoc}) % ${qLower}
    )
  `;

  const scoreSql = Prisma.sql`(
    (CASE WHEN lower(t."title") = ${qLower} THEN 100.0
          WHEN lower(t."destination") = ${qLower} THEN 90.0
          ELSE 0.0 END)
    + (CASE WHEN starts_with(lower(t."title"), ${qLower}) THEN 40.0
            WHEN starts_with(lower(t."destination"), ${qLower}) THEN 32.0
            ELSE 0.0 END)
    + (CASE WHEN ${tsMatch} THEN 15.0 + ts_rank_cd(${tripTsv}, plainto_tsquery('english', ${q})) * 20.0 ELSE 0.0 END)
    + word_similarity(${qLower}, ${tripDoc}) * 18.0
    + similarity(${qLower}, lower(t."title")) * 12.0
  )`;

  const [rows, countRows] = await Promise.all([
    tx.$queryRaw(Prisma.sql`
      SELECT
        t."id",
        t."title",
        t."destination",
        t."originCity",
        t."startDate",
        t."budget",
        t."vibe",
        t."description",
        t."coverImage",
        t."totalSlots",
        host."isVerified" AS "hostIsVerified",
        t."updatedAt",
        (lower(t."title") = ${qLower} OR lower(t."destination") = ${qLower}) AS "isExact",
        (starts_with(lower(t."title"), ${qLower}) OR starts_with(lower(t."destination"), ${qLower})) AS "isPrefix",
        (${tsMatch}) AS "isFulltext",
        ${scoreSql} AS "score"
      FROM "Trip" t
      INNER JOIN "User" host ON host."id" = t."hostId"
      WHERE ${whereSql}
      ORDER BY "score" DESC, t."startDate" ASC, t."updatedAt" DESC
      LIMIT ${limit}
      OFFSET ${offset}
    `),
    tx.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM "Trip" t
      INNER JOIN "User" host ON host."id" = t."hostId"
      WHERE ${whereSql}
    `),
  ]);

  const mapped = (Array.isArray(rows) ? rows : []).map((r) =>
    sanitizeSearchRow({
      id: r.id,
      entityType: 'trip',
      title: r.title,
      subtitle: [
        r.originCity ? `${r.originCity} → ${r.destination}` : r.destination,
        r.budget ? `₹${Number(r.budget).toLocaleString('en-IN')}` : null,
      ]
        .filter(Boolean)
        .join(' • '),
      snippet: r.description || r.vibe || null,
      city: r.destination || null,
      budget: r.budget ?? null,
      startDate: r.startDate,
      image: r.coverImage || null,
      badge: r.vibe || 'Trip',
      isVerified: Boolean(r.hostIsVerified),
      url: buildSearchResultUrl('trip', r.id),
      matchTier: resolveMatchTier(r),
      score: Number(Number(r.score || 0).toFixed(4)),
      updatedAt: r.updatedAt,
    })
  );

  return {
    items: mapped,
    total: Number(countRows?.[0]?.total || 0),
  };
}

/**
 * Executes indexed Community search using Community_search_tsv_idx + Community_search_doc_trgm_idx.
 */
async function searchCommunitiesEntity(tx, { q, qLower, prefixTsQuery, limit, offset }) {
  const commTsv = Prisma.sql`(
    setweight(to_tsvector('english', coalesce(c."name", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(c."category", '')), 'B') ||
    setweight(to_tsvector('english', coalesce(c."city", '')), 'A') ||
    setweight(to_tsvector('english', coalesce(c."description", '')), 'C')
  )`;
  const commDoc = Prisma.sql`lower(
    coalesce(c."name", '') || ' ' ||
    coalesce(c."category", '') || ' ' ||
    coalesce(c."city", '') || ' ' ||
    coalesce(c."description", '')
  )`;

  const tsMatch = buildTsMatchSql(commTsv, q, prefixTsQuery);

  const whereSql = Prisma.sql`
    (
      ${tsMatch}
      OR ${qLower} <% (${commDoc})
      OR (${commDoc}) % ${qLower}
    )
  `;

  const scoreSql = Prisma.sql`(
    (CASE WHEN lower(c."name") = ${qLower} THEN 100.0
          WHEN lower(c."city") = ${qLower} THEN 80.0
          ELSE 0.0 END)
    + (CASE WHEN starts_with(lower(c."name"), ${qLower}) THEN 40.0
            WHEN starts_with(lower(c."city"), ${qLower}) THEN 25.0
            ELSE 0.0 END)
    + (CASE WHEN ${tsMatch} THEN 15.0 + ts_rank_cd(${commTsv}, plainto_tsquery('english', ${q})) * 20.0 ELSE 0.0 END)
    + word_similarity(${qLower}, ${commDoc}) * 18.0
    + similarity(${qLower}, lower(c."name")) * 12.0
  )`;

  const [rows, countRows] = await Promise.all([
    tx.$queryRaw(Prisma.sql`
      SELECT
        c."id",
        c."name",
        c."category",
        c."city",
        c."description",
        c."avatar",
        c."coverImg",
        c."membersCount",
        c."updatedAt",
        (lower(c."name") = ${qLower} OR lower(c."city") = ${qLower}) AS "isExact",
        (starts_with(lower(c."name"), ${qLower}) OR starts_with(lower(c."city"), ${qLower})) AS "isPrefix",
        (${tsMatch}) AS "isFulltext",
        ${scoreSql} AS "score"
      FROM "Community" c
      WHERE ${whereSql}
      ORDER BY "score" DESC, c."membersCount" DESC, c."updatedAt" DESC
      LIMIT ${limit}
      OFFSET ${offset}
    `),
    tx.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM "Community" c
      WHERE ${whereSql}
    `),
  ]);

  const mapped = (Array.isArray(rows) ? rows : []).map((r) =>
    sanitizeSearchRow({
      id: r.id,
      entityType: 'community',
      title: r.name,
      subtitle: [r.category, r.city, `${Number(r.membersCount || 0)} members`].filter(Boolean).join(' • '),
      snippet: r.description || null,
      city: r.city || null,
      membersCount: Number(r.membersCount || 0),
      image: r.avatar || r.coverImg || null,
      badge: r.category || 'Community',
      isVerified: true,
      url: buildSearchResultUrl('community', r.id),
      matchTier: resolveMatchTier(r),
      score: Number(Number(r.score || 0).toFixed(4)),
      updatedAt: r.updatedAt,
    })
  );

  return {
    items: mapped,
    total: Number(countRows?.[0]?.total || 0),
  };
}

/**
 * Runs a single indexed global search transaction with PgBouncer-safe
 * transaction-local pg_trgm thresholds.
 */
async function executeGlobalSearch({ q, type, page, limit, offset, excludedIds }) {
  const qLower = q.toLowerCase();
  const prefixTsQuery = buildPrefixTsQuery(q);

  const runQueries = async (tx) => {
    if (typeof tx.$executeRaw === 'function') {
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('pg_trgm.similarity_threshold', ${TRGM_SIMILARITY_THRESHOLD}, true)`
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${TRGM_WORD_SIMILARITY_THRESHOLD}, true)`
      );
    }

    const perEntityLimit = type === 'all' ? Math.min(200, offset + limit) : limit;
    const perEntityOffset = type === 'all' ? 0 : offset;

    const counts = {
      users: 0,
      pgs: 0,
      roommates: 0,
      trips: 0,
      communities: 0,
    };
    const groupedPool = [];

    const want = (key) => type === 'all' || type === key;
    const baseArgs = {
      q,
      qLower,
      prefixTsQuery,
      excludedIds,
      limit: perEntityLimit,
      offset: perEntityOffset,
    };

    if (want('users')) {
      const r = await searchUsersEntity(tx, baseArgs);
      counts.users = r.total;
      groupedPool.push(...r.items);
    }
    if (want('pgs')) {
      const r = await searchPgsEntity(tx, baseArgs);
      counts.pgs = r.total;
      groupedPool.push(...r.items);
    }
    if (want('roommates')) {
      const r = await searchRoommatesEntity(tx, baseArgs);
      counts.roommates = r.total;
      groupedPool.push(...r.items);
    }
    if (want('trips')) {
      const r = await searchTripsEntity(tx, baseArgs);
      counts.trips = r.total;
      groupedPool.push(...r.items);
    }
    if (want('communities')) {
      const r = await searchCommunitiesEntity(tx, baseArgs);
      counts.communities = r.total;
      groupedPool.push(...r.items);
    }

    const sortByRank = (a, b) => {
      if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
      const aTime = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bTime = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bTime - aTime;
    };

    groupedPool.sort(sortByRank);

    const total =
      counts.users + counts.pgs + counts.roommates + counts.trips + counts.communities;
    const results = (type === 'all' ? groupedPool.slice(offset, offset + limit) : groupedPool).map(
      sanitizeSearchRow
    );
    const suggestions = buildGroupedSuggestions(groupedPool, 5);

    return {
      query: q,
      type,
      results,
      suggestions,
      counts,
      hasFuzzyMatches: results.some((item) => item.matchTier === 'fuzzy'),
      total,
    };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(runQueries, { maxWait: 5000, timeout: 10000 });
  }
  return runQueries(prisma);
}

/**
 * @desc    Global search across Users, PGs, Roommates, Trips & Communities
 *          combining PostgreSQL tsvector full-text + pg_trgm trigram similarity.
 * @route   GET /api/v1/search?q=&type=all|users|pgs|roommates|trips|communities&page=1&limit=20
 * @access  Public (optionally authenticated to filter blocked users)
 */
const globalSearch = asyncHandler(async (req, res) => {
  const q = req.query.q;
  const type = req.query.type || 'all';
  const { page, limit, offset } = getSearchPagination(req.query);
  const viewerId = req.user?.id || null;

  let excludedIds = [];
  if (viewerId) {
    const blockedSet = await getBlockedUserIds(prisma, viewerId);
    excludedIds = Array.from(blockedSet);
  }

  const compute = () =>
    executeGlobalSearch({
      q,
      type,
      page,
      limit: Math.min(limit, MAX_SEARCH_LIMIT),
      offset,
      excludedIds,
    });

  let payload;
  let hit = false;

  // Cache only anonymous searches (authenticated results depend on viewer's block list)
  if (!viewerId) {
    const cacheKey = buildCacheKey('search:global', { q: q.toLowerCase(), type, page, limit });
    const cached = await getOrSetCache(cacheKey, 45, compute);
    payload = cached.value;
    hit = cached.hit;
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
  } else {
    payload = await compute();
    res.setHeader('X-Cache', 'BYPASS');
  }

  const pagination = buildPaginationMeta(page, limit, payload.total);

  return res.status(200).json({
    success: true,
    data: {
      query: payload.query,
      type: payload.type,
      results: payload.results,
      suggestions: payload.suggestions,
      counts: payload.counts,
      hasFuzzyMatches: payload.hasFuzzyMatches,
    },
    pagination,
  });
});

module.exports = {
  globalSearch,
  executeGlobalSearch,
  searchUsersEntity,
  searchPgsEntity,
  searchRoommatesEntity,
  searchTripsEntity,
  searchCommunitiesEntity,
};
