const { z } = require('zod');

const createReportSchema = z
  .object({
    targetType: z.enum(['USER', 'PG', 'ROOMMATE', 'TRIP', 'COMMUNITY_POST', 'MESSAGE']),
    targetId: z.string().trim().min(1, 'Target ID is required.').max(120),
    reason: z.string().trim().min(3, 'Please select or enter a reason.').max(120),
    details: z.string().trim().max(1000).optional(),
  })
  .strict();

module.exports = {
  createReportSchema,
};
