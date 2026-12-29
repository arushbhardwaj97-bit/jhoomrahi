const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');
const { imageStringSchema } = require('../utils/imageSchema');

const communityIdParamSchema = z.object({
  id: z.string().uuid('Invalid community ID format.'),
});

const communityPostParamSchema = z.object({
  id: z.string().uuid('Invalid community ID format.'),
  postId: z.string().uuid('Invalid post ID format.'),
});

const createCommunitySchema = z
  .object({
    name: z
      .string({ required_error: 'Community name is required.' })
      .trim()
      .min(3, 'Name must be at least 3 characters.')
      .max(80),
    category: z
      .string({ required_error: 'Category is required.' })
      .trim()
      .min(2, 'Category must be at least 2 characters.')
      .max(60),
    city: z
      .string({ required_error: 'City is required.' })
      .trim()
      .min(2, 'City must be at least 2 characters.')
      .max(80),
    description: z.string().trim().max(500).optional(),
    avatar: imageStringSchema.optional(),
    coverImg: imageStringSchema.optional(),
  })
  .strict();

const createCommunityPostSchema = z
  .object({
    content: z
      .string({ required_error: 'Post content is required.' })
      .trim()
      .min(1, 'Post content cannot be empty.')
      .max(2000, 'Post content cannot exceed 2000 characters.'),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).optional().default([]),
    image: imageStringSchema.optional(),
    images: z.array(imageStringSchema).max(5).optional(),
  })
  .strict();

const updateCommunityPostSchema = z
  .object({
    content: z.string().trim().min(1, 'Post content cannot be empty.').max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
    image: imageStringSchema.nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const updateCommunitySchema = createCommunitySchema
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const communityQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
  city: z.string().trim().max(80).optional(),
  category: z.string().trim().max(60).optional(),
  sortBy: z.enum(['popular', 'newest', 'name']).default('popular'),
});

module.exports = {
  communityIdParamSchema,
  communityPostParamSchema,
  createCommunitySchema,
  updateCommunitySchema,
  createCommunityPostSchema,
  updateCommunityPostSchema,
  communityQuerySchema,
};
