const express = require('express');
const validate = require('../middlewares/validate');
const { chatLimiter } = require('../middlewares/rateLimiters');
const {
  chatIdParamSchema,
  createChatSchema,
  sendMessageSchema,
  chatQuerySchema,
  chatMessagesQuerySchema,
} = require('../validators/chatValidator');
const {
  getChats,
  getChatById,
  createChat,
  sendMessage,
  deleteChat,
} = require('../controllers/chatController');

const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', validate(chatQuerySchema, 'query'), getChats);
router.get(
  '/:id',
  validate(chatIdParamSchema, 'params'),
  validate(chatMessagesQuerySchema, 'query'),
  getChatById
);
router.post('/', chatLimiter, validate(createChatSchema), createChat);
router.post(
  '/:id/messages',
  chatLimiter,
  validate(chatIdParamSchema, 'params'),
  validate(sendMessageSchema),
  sendMessage
);
router.delete('/:id', chatLimiter, validate(chatIdParamSchema, 'params'), deleteChat);

module.exports = router;
