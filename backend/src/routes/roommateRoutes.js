const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const {
  roommateIdParamSchema,
  createRoommateSchema,
  updateRoommateSchema,
  roommateQuerySchema,
} = require('../validators/roommateValidator');
const {
  getRoommates,
  getMyRoommateProfile,
  getRoommateById,
  createRoommateProfile,
  updateRoommateProfile,
  deleteRoommateProfile,
} = require('../controllers/roommateController');

const router = express.Router();

router.get('/', validate(roommateQuerySchema, 'query'), getRoommates);
router.get('/me', protect, getMyRoommateProfile);
router.get('/:id', validate(roommateIdParamSchema, 'params'), getRoommateById);

router.post('/', protect, validate(createRoommateSchema), createRoommateProfile);
router.put(
  '/:id',
  protect,
  validate(roommateIdParamSchema, 'params'),
  validate(updateRoommateSchema),
  updateRoommateProfile
);
router.delete('/:id', protect, validate(roommateIdParamSchema, 'params'), deleteRoommateProfile);

module.exports = router;
