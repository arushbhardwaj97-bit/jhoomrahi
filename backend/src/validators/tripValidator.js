const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');
const { imageStringSchema } = require('../utils/imageSchema');
const { safeIdSchema } = require('../utils/idSchema');

const tripIdParamSchema = z.object({
  id: safeIdSchema('trip ID'),
});

const tripBaseSchema = z.object({
  title: z
    .string({ required_error: 'Trip title is required.' })
    .trim()
    .min(5, 'Title must be at least 5 characters.')
    .max(120),
  destination: z
    .string({ required_error: 'Destination is required.' })
    .trim()
    .min(2, 'Destination must be at least 2 characters.')
    .max(100),
  originCity: z.string().trim().min(2).max(80).optional(),
  startDate: z.coerce.date({ required_error: 'Start date is required.' }),
  endDate: z.coerce.date({ required_error: 'End date is required.' }),
  startTime: z.string().trim().max(20).optional(),
  endTime: z.string().trim().max(20).optional(),
  budget: z
    .number({ required_error: 'Estimated budget is required.' })
    .int('Budget must be a whole number.')
    .positive('Budget must be greater than 0.')
    .max(1000000),
  vibe: z.string().trim().max(80).optional(),
  transportMode: z.string().trim().max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  totalSlots: z.number().int().min(2).max(50).optional().default(6),
  coverImage: imageStringSchema.optional(),
  image: imageStringSchema.optional(),
  images: z.array(imageStringSchema).max(10).optional(),
});

const createTripSchema = tripBaseSchema
  .strict()
  .refine((data) => data.endDate >= data.startDate, {
    message: 'End date must be on or after start date.',
    path: ['endDate'],
  });

const updateTripSchema = tripBaseSchema
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  })
  .refine(
    (data) => !(data.startDate && data.endDate && data.endDate < data.startDate),
    {
      message: 'End date must be on or after start date.',
      path: ['endDate'],
    }
  );

const tripQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  destination: z.string().trim().max(100).optional(),
  originCity: z.string().trim().max(80).optional(),
  vibe: z.string().trim().max(80).optional(),
  maxBudget: z.coerce.number().int().positive().optional(),
  startAfter: z.coerce.date().optional(),
  sortBy: z.enum(['soonest', 'newest', 'budget_asc', 'budget_desc']).default('soonest'),
});

module.exports = {
  tripIdParamSchema,
  createTripSchema,
  updateTripSchema,
  tripQuerySchema,
};
