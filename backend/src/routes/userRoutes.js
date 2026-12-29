const express = require('express');
const validate = require('../middlewares/validate');
const { searchLimiter, connectLimiter, writeLimiter } = require('../middlewares/rateLimiters');
const {
  userIdParamSchema,
  userSearchQuerySchema,
  blockUserSchema,
  updateMeSchema,
  sessionIdParamSchema,
} = require('../validators/userValidator');
const {
  searchUsers,
  getPublicUserProfile,
  updateMyProfile,
  getBlockedUsers,
  blockUser,
  unblockUser,
  recordProfileVisit,
  getMyProfileVisits,
} = require('../controllers/userController');
const {
  getActiveSessions,
  revokeSession,
  revokeOtherSessions,
} = require('../controllers/authController');

const { protect, optionalProtect } = require('../middlewares/authMiddleware');

const router = express.Router();

// Private authenticated routes (placed before /:id so static paths match first)
router.get('/search', protect, searchLimiter, validate(userSearchQuerySchema, 'query'), searchUsers);
router.put('/me', protect, writeLimiter, validate(updateMeSchema), updateMyProfile);
router.get('/me/visits', protect, getMyProfileVisits);
router.get('/blocked', protect, getBlockedUsers);

router.get('/sessions', protect, getActiveSessions);
router.delete('/sessions', protect, revokeOtherSessions);
router.delete('/sessions/:id', protect, validate(sessionIdParamSchema, 'params'), revokeSession);

// Profile visit tracking (deduped per viewer per day)
router.post('/:id/visit', protect, writeLimiter, validate(userIdParamSchema, 'params'), recordProfileVisit);

// Block / unblock
router.post('/:id/block', protect, connectLimiter, validate(userIdParamSchema, 'params'), validate(blockUserSchema), blockUser);
router.delete('/:id/block', protect, connectLimiter, validate(userIdParamSchema, 'params'), unblockUser);

// Public user profile view (respects privacy settings & viewer connection context)
router.get('/:id', optionalProtect, validate(userIdParamSchema, 'params'), getPublicUserProfile);

module.exports = router;
