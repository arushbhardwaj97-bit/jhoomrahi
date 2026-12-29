const express = require('express');
const validate = require('../middlewares/validate');
const { optionalProtect } = require('../middlewares/authMiddleware');
const { searchLimiter } = require('../middlewares/rateLimiters');
const { globalSearchQuerySchema } = require('../validators/searchValidator');
const { globalSearch } = require('../controllers/searchController');

const router = express.Router();

// Global full-text + trigram fuzzy search across all public entities
router.get(
  '/',
  optionalProtect,
  searchLimiter,
  validate(globalSearchQuerySchema, 'query'),
  globalSearch
);

module.exports = router;
