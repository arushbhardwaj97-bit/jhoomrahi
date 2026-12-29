const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');
const { safeIdSchema } = require('../utils/idSchema');

const roommateIdParamSchema = z.object({
  id: safeIdSchema('roommate profile ID'),
});

const createRoommateSchema = z
  .object({
    sleepHabit: z
      .string({ required_error: 'Sleep habit is required.' })
      .trim()
      .min(2)
      .max(40),
    foodHabit: z
      .string({ required_error: 'Food habit is required.' })
      .trim()
      .min(2)
      .max(40),
    cleanliness: z
      .string({ required_error: 'Cleanliness preference is required.' })
      .trim()
      .min(2)
      .max(40),
    budget: z
      .number({ required_error: 'Monthly budget is required.' })
      .int('Budget must be a whole number.')
      .positive('Budget must be greater than 0.')
      .max(500000),
    city: z.string().trim().min(2).max(80).optional(),
    targetAreas: z.array(z.string().trim().min(1).max(80)).max(10).optional().default([]),
    seekingGender: z.enum(['UNISEX', 'MALE', 'FEMALE']).optional().default('UNISEX'),
    hasFlat: z.boolean().optional().default(false),
    moveInDate: z.string().trim().max(60).optional(),
    bio: z.string().trim().max(500).optional(),
    hobbies: z.array(z.string().trim().min(1).max(40)).max(15).optional().default([]),
  })
  .strict();

const updateRoommateSchema = createRoommateSchema
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const roommateQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  city: z.string().trim().max(80).optional(),
  minBudget: z.coerce.number().int().min(0).optional(),
  maxBudget: z.coerce.number().int().positive().optional(),
  sleepHabit: z.string().trim().max(40).optional(),
  foodHabit: z.string().trim().max(40).optional(),
  cleanliness: z.string().trim().max(40).optional(),
  seekingGender: z.enum(['UNISEX', 'MALE', 'FEMALE']).optional(),
  hasFlat: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
  sortBy: z.enum(['newest', 'budget_asc', 'budget_desc']).default('newest'),
});

module.exports = {
  roommateIdParamSchema,
  createRoommateSchema,
  updateRoommateSchema,
  roommateQuerySchema,
};
