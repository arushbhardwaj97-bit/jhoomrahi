const express = require('express');
const validate = require('../middlewares/validate');
const { optionalProtect } = require('../middlewares/authMiddleware');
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

const router = express.Router();

router.get('/cities', getCities);
router.get('/cities/:slug', getCityBySlug);
router.get('/live-places', searchLivePlaces);
router.get('/trending', optionalProtect, getTrendingPlaces);
router.get('/places', optionalProtect, validate(placeQuerySchema, 'query'), getPlaces);
router.get('/places/:id', optionalProtect, validate(placeIdParamSchema, 'params'), getPlaceById);
router.post(
  '/places/:id/vote',
  optionalProtect,
  validate(placeIdParamSchema, 'params'),
  validate(votePlaceSchema),
  votePlace
);

module.exports = router;
