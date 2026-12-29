const express = require('express');
const validate = require('../middlewares/validate');
const { searchLimiter, writeLimiter } = require('../middlewares/rateLimiters');
const { idempotency } = require('../middlewares/idempotencyMiddleware');
const { protect } = require('../middlewares/authMiddleware');
const {
  tripIdParamSchema,
  createTripSchema,
  updateTripSchema,
  tripQuerySchema,
} = require('../validators/tripValidator');
const {
  getTrips,
  getJoinedTrips,
  getTripById,
  createTrip,
  updateTrip,
  deleteTrip,
  joinTrip,
  leaveTrip,
} = require('../controllers/tripController');

const router = express.Router();

router.get('/', searchLimiter, validate(tripQuerySchema, 'query'), getTrips);
router.get('/joined', protect, getJoinedTrips);
router.get('/:id', validate(tripIdParamSchema, 'params'), getTripById);

router.post('/', protect, writeLimiter, idempotency(), validate(createTripSchema), createTrip);
router.put(
  '/:id',
  protect,
  writeLimiter,
  validate(tripIdParamSchema, 'params'),
  validate(updateTripSchema),
  updateTrip
);
router.delete('/:id', protect, writeLimiter, validate(tripIdParamSchema, 'params'), deleteTrip);

router.post('/:id/join', protect, writeLimiter, idempotency(), validate(tripIdParamSchema, 'params'), joinTrip);
router.delete('/:id/leave', protect, writeLimiter, validate(tripIdParamSchema, 'params'), leaveTrip);

module.exports = router;
