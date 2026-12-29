const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');
const { imageStringSchema } = require('../utils/imageSchema');
const { safeIdSchema } = require('../utils/idSchema');

const pgIdParamSchema = z.object({
  id: safeIdSchema('PG ID'),
});

const createPgSchema = z
  .object({
    title: z
      .string({ required_error: 'Title is required.' })
      .trim()
      .min(5, 'Title must be at least 5 characters.')
      .max(120, 'Title cannot exceed 120 characters.'),
    tagline: z.string().trim().max(180).optional(),
    type: z
      .string({ required_error: 'Property type is required.' })
      .trim()
      .min(2, 'Property type must be at least 2 characters.')
      .max(60),
    gender: z.enum(['UNISEX', 'MALE', 'FEMALE']).optional().default('UNISEX'),
    city: z
      .string({ required_error: 'City is required.' })
      .trim()
      .min(2, 'City must be at least 2 characters.')
      .max(80),
    area: z
      .string({ required_error: 'Area is required.' })
      .trim()
      .min(2, 'Area must be at least 2 characters.')
      .max(100),
    fullAddress: z.string().trim().max(250).optional(),
    rent: z
      .number({ required_error: 'Monthly rent is required.' })
      .int('Rent must be a whole number.')
      .positive('Rent must be greater than 0.')
      .max(500000),
    deposit: z
      .number({ required_error: 'Security deposit is required.' })
      .int('Deposit must be a whole number.')
      .min(0, 'Deposit cannot be negative.')
      .max(2000000),
    amenities: z.array(z.string().trim().min(1).max(60)).max(25).optional().default([]),
    images: z.array(imageStringSchema).max(10).optional().default([]),
    image: imageStringSchema.optional(),
    description: z.string().trim().max(2000).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    nearbyColleges: z.array(z.string().trim().min(1).max(100)).max(10).optional().default([]),
  })
  .strict();

const updatePgSchema = createPgSchema
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const pgQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  city: z.string().trim().max(80).optional(),
  area: z.string().trim().max(100).optional(),
  type: z.string().trim().max(60).optional(),
  gender: z.enum(['UNISEX', 'MALE', 'FEMALE']).optional(),
  minRent: z.coerce.number().int().min(0).optional(),
  maxRent: z.coerce.number().int().positive().optional(),
  amenity: z.string().trim().max(60).optional(),
  verifiedOnly: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  maxDistanceKm: z.coerce.number().positive().max(200).optional(),
  sortBy: z.enum(['newest', 'rent_asc', 'rent_desc', 'rating', 'distance']).default('newest'),
});

module.exports = {
  pgIdParamSchema,
  createPgSchema,
  updatePgSchema,
  pgQuerySchema,
};
