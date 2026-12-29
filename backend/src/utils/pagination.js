const { z } = require('zod');

const MAX_PAGE_LIMIT = 100;
const DEFAULT_PAGE_LIMIT = 12;

const paginationFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
};

/**
 * Extracts validated page/limit values and computes Prisma skip offset.
 * Safely caps `limit` at MAX_PAGE_LIMIT (100) to prevent unbounded queries.
 * @param {{ page?: number, limit?: number }} query
 */
const getPaginationParams = (query = {}) => {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : DEFAULT_PAGE_LIMIT;
  const skip = (page - 1) * limit;
  return { page, limit, skip };
};

/**
 * Builds consistent pagination metadata for list endpoints.
 * @param {number} page
 * @param {number} limit
 * @param {number} total
 */
const buildPaginationMeta = (page, limit, total) => {
  const safeLimit = Math.max(1, limit);
  const totalPages = Math.ceil(total / safeLimit);
  return {
    page,
    limit: safeLimit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
};

module.exports = {
  MAX_PAGE_LIMIT,
  DEFAULT_PAGE_LIMIT,
  paginationFields,
  getPaginationParams,
  buildPaginationMeta,
};
