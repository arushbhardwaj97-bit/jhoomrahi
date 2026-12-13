const { z } = require('zod');
const { paginationFields } = require('../utils/pagination');

const connectionIdParamSchema = z.object({
  id: z.string().uuid('Invalid connection ID format.'),
});

const createConnectionSchema = z
  .object({
    receiverId: z
      .string({ required_error: 'Receiver ID is required.' })
      .uuid('Invalid receiver ID format.'),
  })
  .strict();

const updateConnectionSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'DECLINED'], {
      required_error: 'Status must be ACCEPTED or DECLINED.',
    }),
  })
  .strict();

const connectionQuerySchema = z.object({
  ...paginationFields,
  status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).optional(),
  direction: z.enum(['all', 'sent', 'received']).default('all'),
});

module.exports = {
  connectionIdParamSchema,
  createConnectionSchema,
  updateConnectionSchema,
  connectionQuerySchema,
};
