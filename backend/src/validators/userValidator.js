const { z } = require('zod');
const { imageStringSchema } = require('../utils/imageSchema');

const userSearchQuerySchema = z.object({
  q: z.string().trim().max(100, 'Search query cannot exceed 100 characters.').optional().default(''),
});

const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(80).optional(),
    city: z.string().trim().max(80).optional(),
    bio: z.string().trim().max(500).optional(),
    avatar: imageStringSchema.optional(),
    role: z.enum(['STUDENT', 'PROFESSIONAL', 'OWNER']).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const sessionIdParamSchema = z.object({
  id: z.string().uuid('Invalid session ID format.'),
});

module.exports = {
  userSearchQuerySchema,
  updateMeSchema,
  sessionIdParamSchema,
};
