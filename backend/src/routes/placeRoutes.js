const express = require('express');
const validate = require('../middlewares/validate');
const { searchLimiter, writeLimiter } = require('../middlewares/rateLimiters');
const {
  placeIdParamSchema,
  placeQuerySchema,
  votePlaceSchema,
} = require('../validators/placeValidator');
const {
  getPlaces,
  getTrendingPlaces,
  getPlaceById,
  votePlace,
  getCities,
  getCityBySlug,
  searchLivePlaces,
} = require('../controllers/placeController');

const { optionalProtect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.get('/cities', searchLimiter, getCities);
router.get('/cities/:slug', searchLimiter, getCityBySlug);
router.get('/live-places', searchLimiter, searchLivePlaces);
router.get('/trending', searchLimiter, optionalProtect, getTrendingPlaces);
router.get('/places', searchLimiter, optionalProtect, validate(placeQuerySchema, 'query'), getPlaces);
router.get('/places/:id', optionalProtect, validate(placeIdParamSchema, 'params'), getPlaceById);
router.post(
  '/places/:id/vote',
  writeLimiter,
  optionalProtect,
  validate(placeIdParamSchema, 'params'),
  validate(votePlaceSchema),
  votePlace
);

module.exports = router;
