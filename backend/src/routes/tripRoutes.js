const express = require('express');
const validate = require('../middlewares/validate');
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

router.get('/', validate(tripQuerySchema, 'query'), getTrips);
router.get('/joined', protect, getJoinedTrips);
router.get('/:id', validate(tripIdParamSchema, 'params'), getTripById);

router.post('/', protect, validate(createTripSchema), createTrip);
router.put(
  '/:id',
  protect,
  validate(tripIdParamSchema, 'params'),
  validate(updateTripSchema),
  updateTrip
);
router.delete('/:id', protect, validate(tripIdParamSchema, 'params'), deleteTrip);

router.post('/:id/join', protect, validate(tripIdParamSchema, 'params'), joinTrip);
router.delete('/:id/leave', protect, validate(tripIdParamSchema, 'params'), leaveTrip);

module.exports = router;
