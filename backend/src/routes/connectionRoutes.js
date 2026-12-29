const express = require('express');
const validate = require('../middlewares/validate');
const { connectLimiter } = require('../middlewares/rateLimiters');
const { idempotency } = require('../middlewares/idempotencyMiddleware');
const {
  connectionIdParamSchema,
  createConnectionSchema,
  updateConnectionSchema,
  connectionQuerySchema,
} = require('../validators/connectionValidator');
const {
  getConnections,
  sendConnectionRequest,
  respondToConnection,
  deleteConnection,
} = require('../controllers/connectionController');

const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', validate(connectionQuerySchema, 'query'), getConnections);
router.post('/', connectLimiter, idempotency(), validate(createConnectionSchema), sendConnectionRequest);
router.patch(
  '/:id',
  connectLimiter,
  validate(connectionIdParamSchema, 'params'),
  validate(updateConnectionSchema),
  respondToConnection
);
router.delete('/:id', connectLimiter, validate(connectionIdParamSchema, 'params'), deleteConnection);

module.exports = router;
