const express = require('express');
const validate = require('../middlewares/validate');
const { searchLimiter, writeLimiter } = require('../middlewares/rateLimiters');
const { idempotency } = require('../middlewares/idempotencyMiddleware');
const {
  pgIdParamSchema,
  createPgSchema,
  updatePgSchema,
  pgQuerySchema,
} = require('../validators/pgValidator');
const {
  getPGs,
  getMyPGs,
  getPGById,
  getSavedPGs,
  savePG,
  unsavePG,
  createPG,
  updatePG,
  deletePG,
} = require('../controllers/pgController');

const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.get('/', searchLimiter, validate(pgQuerySchema, 'query'), getPGs);
router.get('/mine', protect, getMyPGs);
router.get('/saved', protect, getSavedPGs);
router.get('/:id', validate(pgIdParamSchema, 'params'), getPGById);

router.post('/', protect, writeLimiter, idempotency(), validate(createPgSchema), createPG);
router.post('/:id/save', protect, writeLimiter, idempotency(), validate(pgIdParamSchema, 'params'), savePG);
router.delete('/:id/save', protect, writeLimiter, validate(pgIdParamSchema, 'params'), unsavePG);
router.put('/:id', protect, writeLimiter, validate(pgIdParamSchema, 'params'), validate(updatePgSchema), updatePG);
router.delete('/:id', protect, writeLimiter, validate(pgIdParamSchema, 'params'), deletePG);

module.exports = router;
