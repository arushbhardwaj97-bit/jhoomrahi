const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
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

const router = express.Router();

router.use(protect);

router.get('/', validate(connectionQuerySchema, 'query'), getConnections);
router.post('/', validate(createConnectionSchema), sendConnectionRequest);
router.patch(
  '/:id',
  validate(connectionIdParamSchema, 'params'),
  validate(updateConnectionSchema),
  respondToConnection
);
router.delete('/:id', validate(connectionIdParamSchema, 'params'), deleteConnection);

module.exports = router;
