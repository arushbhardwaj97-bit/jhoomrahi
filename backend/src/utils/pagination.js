const { z } = require('zod');

const paginationFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
};

/**
 * Extracts validated page/limit values and computes Prisma skip offset.
 * @param {{ page?: number, limit?: number }} query
 */
const getPaginationParams = (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 12));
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
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
};

module.exports = {
  paginationFields,
  getPaginationParams,
  buildPaginationMeta,
};
