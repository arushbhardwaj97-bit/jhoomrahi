const { z } = require('zod');
const { imageStringSchema } = require('../utils/imageSchema');
const { safeIdSchema } = require('../utils/idSchema');

const userIdParamSchema = z.object({
  id: safeIdSchema('user ID'),
});

const userSearchQuerySchema = z.object({
  q: z.string().trim().max(100, 'Search query cannot exceed 100 characters.').optional().default(''),
});

const blockUserSchema = z
  .object({
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
  .optional()
  .default({});

const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(80).optional(),
    city: z.string().trim().max(80).optional(),
    college: z.string().trim().max(120).optional().nullable(),
    bio: z.string().trim().max(500).optional(),
    avatar: imageStringSchema.optional(),
    role: z.enum(['STUDENT', 'PROFESSIONAL', 'OWNER']).optional(),
    interests: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    onboardingCompleted: z.boolean().optional(),
    isPrivate: z.boolean().optional(),
    showCity: z.boolean().optional(),
    showSaved: z.boolean().optional(),
    allowConnectionRequests: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

const sessionIdParamSchema = z.object({
  id: z.string().uuid('Invalid session ID format.'),
});

module.exports = {
  userIdParamSchema,
  userSearchQuerySchema,
  blockUserSchema,
  updateMeSchema,
  sessionIdParamSchema,
};
