const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');

const placeIdParamSchema = z.object({
  id: z
    .string({ required_error: 'Place ID is required.' })
    .trim()
    .min(1, 'Place ID is required.')
    .max(120, 'Invalid Place ID format.'),
});

const placeQuerySchema = z.object({
  ...paginationFields,
  category: z
    .string()
    .trim()
    .transform((val) => val.toLowerCase())
    .pipe(z.enum(['all', 'food', 'places', 'fun']))
    .optional(),
  city: z.string().trim().max(80).optional(),
  search: z.string().trim().max(100).optional(),
  priceLevel: z.coerce.number().int().min(1).max(3).optional(),
  tag: z.string().trim().max(60).optional(),
  sortBy: z.enum(['rank', 'rating', 'popular', 'recent', 'newest']).default('rank'),
});

const voteTypeEnum = z.enum(['up', 'down']);

const votePlaceSchema = z
  .object({
    voteType: voteTypeEnum.optional(),
    vote: voteTypeEnum.optional(),
    type: voteTypeEnum.optional(),
    previousVote: voteTypeEnum.nullable().optional(),
  })
  .strict()
  .refine((data) => Boolean(data.voteType || data.vote || data.type), {
    message: 'voteType must be either "up" or "down".',
  })
  .transform((data) => ({
    voteType: data.voteType || data.vote || data.type,
    previousVote: data.previousVote ?? null,
  }));

module.exports = {
  placeIdParamSchema,
  placeQuerySchema,
  votePlaceSchema,
};
