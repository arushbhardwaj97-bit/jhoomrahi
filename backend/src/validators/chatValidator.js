const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');

const chatIdParamSchema = z.object({
  id: z.string().uuid('Invalid chat ID format.'),
});

const createChatSchema = z
  .object({
    participantId: z.string().uuid('Participant ID must be a valid UUID.').optional(),
    participantIds: z
      .array(z.string().uuid('Each participant ID must be a valid UUID.'))
      .min(1, 'At least one other participant is required.')
      .max(20, 'A chat cannot exceed 20 participants.')
      .optional(),
    name: z.string().trim().min(2).max(80).optional(),
    contextTag: z.string().trim().max(120).optional(),
    isGroup: z.boolean().optional().default(false),
  })
  .strict()
  .refine((data) => Boolean(data.participantId) || (Array.isArray(data.participantIds) && data.participantIds.length > 0), {
    message: 'At least one participantId or participantIds entry is required.',
    path: ['participantId'],
  });

const sendMessageSchema = z
  .object({
    text: z
      .string({ required_error: 'Message text is required.' })
      .trim()
      .min(1, 'Message cannot be empty.')
      .max(2000, 'Message cannot exceed 2000 characters.'),
    type: z.enum(['TEXT', 'STICKER', 'GIF', 'IMAGE']).optional().default('TEXT'),
  })
  .strict();

const chatQuerySchema = z.object({
  ...paginationFields,
  search: z.string().trim().max(100).optional(),
});

const chatMessagesQuerySchema = z.object({
  ...paginationFields,
});

module.exports = {
  chatIdParamSchema,
  createChatSchema,
  sendMessageSchema,
  chatQuerySchema,
  chatMessagesQuerySchema,
};
