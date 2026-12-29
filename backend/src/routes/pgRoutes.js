const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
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

const router = express.Router();

router.get('/', validate(pgQuerySchema, 'query'), getPGs);
router.get('/mine', protect, getMyPGs);
router.get('/saved', protect, getSavedPGs);
router.get('/:id', validate(pgIdParamSchema, 'params'), getPGById);

router.post('/', protect, validate(createPgSchema), createPG);
router.post('/:id/save', protect, validate(pgIdParamSchema, 'params'), savePG);
router.delete('/:id/save', protect, validate(pgIdParamSchema, 'params'), unsavePG);
router.put('/:id', protect, validate(pgIdParamSchema, 'params'), validate(updatePgSchema), updatePG);
router.delete('/:id', protect, validate(pgIdParamSchema, 'params'), deletePG);

module.exports = router;
