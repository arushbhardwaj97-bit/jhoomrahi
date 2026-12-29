const { z } = require('zod');
const {
  VALID_SEARCH_TYPES,
  MIN_SEARCH_QUERY_LEN,
  MAX_SEARCH_QUERY_LEN,
  MAX_SEARCH_LIMIT,
  DEFAULT_SEARCH_LIMIT,
  sanitizeSearchQuery,
} = require('../utils/searchUtils');

const globalSearchQuerySchema = z.object({
  q: z
    .string({ required_error: 'Search query (q) is required.' })
    .transform((val) => sanitizeSearchQuery(val))
    .refine((val) => val.length >= MIN_SEARCH_QUERY_LEN, {
      message: `Search query must be at least ${MIN_SEARCH_QUERY_LEN} characters.`,
    })
    .refine((val) => val.length <= MAX_SEARCH_QUERY_LEN, {
      message: `Search query must not exceed ${MAX_SEARCH_QUERY_LEN} characters.`,
    }),
  type: z
    .string()
    .optional()
    .default('all')
    .transform((val) => String(val || 'all').trim().toLowerCase())
    .refine((val) => VALID_SEARCH_TYPES.includes(val), {
      message: `type must be one of: ${VALID_SEARCH_TYPES.join(', ')}.`,
    }),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
});

module.exports = {
  globalSearchQuerySchema,
};
