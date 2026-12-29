const { z } = require('zod');
const { safeIdSchema } = require('../utils/idSchema');

const uuidParamSchema = z.object({
  id: safeIdSchema('ID'),
});

const moderateSchema = z
  .object({
    moderationStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
    isVerified: z.boolean().optional(),
    rejectionReason: z.string().trim().max(400).nullable().optional(),
  })
  .strict()
  .refine(
    (data) => data.moderationStatus !== undefined || data.isVerified !== undefined,
    { message: 'Provide moderationStatus or isVerified.' }
  );

const updateReportSchema = z
  .object({
    status: z.enum(['OPEN', 'REVIEWED', 'RESOLVED', 'DISMISSED']),
    adminNotes: z.string().trim().max(500).optional(),
    banTargetUser: z.boolean().optional(),
  })
  .strict();

const updateUserSafetySchema = z
  .object({
    isBanned: z.boolean().optional(),
    banReason: z.string().trim().max(300).nullable().optional(),
    isVerified: z.boolean().optional(),
    resetWarnings: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.',
  });

module.exports = {
  uuidParamSchema,
  moderateSchema,
  updateReportSchema,
  updateUserSafetySchema,
};
